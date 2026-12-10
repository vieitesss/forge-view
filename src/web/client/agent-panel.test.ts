// The Agent Panel module on its own: the fold and its chord, the swap, the one follow and the one
// mount step, driven by the fake page these two client test files share — every route, state and
// turn it carries is read from the server's own markup (client/agent-panel.fixture.ts).

import { afterEach, expect, jest, test } from "bun:test";

import { yields } from "../../agent/fake-runner.ts";
import { follow, installAgentPanel, isFoldKey, mountAgentPanel, refreshAgentPanel, type FoldKeyContext } from "./agent-panel.ts";
import {
  clearAgentPanel,
  failedRun,
  fakePage,
  flush,
  heldRun,
  scripted,
  shownOf,
  staged,
  startCommand,
  startMessage,
  swapAnswer,
  type Node,
} from "./agent-panel.fixture.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  jest.useRealTimers();
  clearAgentPanel();
  for (const name of ["document", "confirm", "fetch", "getComputedStyle", "sessionStorage"]) delete globals[name];
});

/** One beat of the follow: the reads it makes, the swap they cause and what the swap starts. */
const beat = async (): Promise<void> => {
  jest.advanceTimersByTime(1000);
  await flush();
};

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<FoldKeyContext> = {}) =>
  isFoldKey({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    composing: false,
    repeat: false,
    typing: false,
    composer: false,
    empty: true,
    open: true,
    ...overrides,
  });

test("⌘⇧K folds the panel from anywhere, a text field included", () => {
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("k", { metaKey: true, shiftKey: true, typing: true })).toBe(true);
});

test("Ctrl+Shift+K folds it off macOS", () => {
  expect(press("k", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("uppercase K, as Shift types it, folds it on either modifier", () => {
  expect(press("K", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("K", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("a bare k types instead", () => {
  expect(press("k")).toBe(false);
  expect(press("k", { metaKey: true })).toBe(false);
});

test("\\ folds the panel outside a field and types inside one", () => {
  expect(press("\\")).toBe(true);
  expect(press("\\", { typing: true })).toBe(false);
});

test("Alt, a hold and a composition are not the panel's keys", () => {
  expect(press("k", { metaKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, composing: true })).toBe(false);
  expect(press("\\", { repeat: true })).toBe(false);
  expect(press("\\", { ctrlKey: true })).toBe(false);
  expect(press("\\", { altKey: true })).toBe(false);
});

test("another key does nothing", () => {
  expect(press("j", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("h", { metaKey: true, shiftKey: true })).toBe(false);
});

test("Escape folds the panel from its own empty composer", () => {
  expect(press("Escape", { composer: true })).toBe(true);
});

test("Escape with text in the composer belongs to the text, and Escape elsewhere on the page is the page's", () => {
  expect(press("Escape", { composer: true, empty: false })).toBe(false);
  expect(press("Escape")).toBe(false);
});

test("Escape never opens a folded panel: there is nothing for it to fold", () => {
  expect(press("Escape", { composer: true, open: false })).toBe(false);
});

/** The owner's answer to the ✕'s question, and every question it was asked. */
const confirming = (said: boolean): string[] => {
  const asked: string[] = [];
  globals["confirm"] = (question: string) => {
    asked.push(question);
    return said;
  };
  return asked;
};

/** A click on the ✕ inside one turn: the delegated handler asks for the selector it knows. */
const clicked = (turn: Node) => {
  const dismiss = { closest: (selector: string) => (selector === "[data-agent-session]" ? turn : null) };
  return { closest: (selector: string) => (selector === "[data-agent-dismiss]" ? dismiss : null) };
};

/** A click on a Stop button: the handler asks for the selector it knows, and the button says where it POSTs. */
const stopClicked = (path: string) => {
  const button = { dataset: path.startsWith("/api/thread/")
    ? { threadStop: path }
    : { agentStop: path } };
  return { closest: (selector: string) => (selector === "[data-thread-stop], [data-agent-stop]" ? button : null) };
};

test("Escape in an empty composer folds the panel and gives the page its focus back", async () => {
  const item = staged(yields([]));
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown, { focused: true });
  installAgentPanel();

  page.listeners.get("keydown")?.({ key: "Escape", preventDefault: () => {} });

  expect(page.folded()).toBe(true);
  // The composer goes with the folded panel, so the caret cannot stay in it.
  expect(page.pageFocused()).toBe(true);
});

test("Escape with text in the composer leaves the panel open, with the text where it was", async () => {
  const item = staged(yields([]));
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown, { focused: true, text: "fix the flaky test" });
  installAgentPanel();

  page.listeners.get("keydown")?.({ key: "Escape", preventDefault: () => {} });

  expect(page.folded()).toBe(false);
  expect(page.pageFocused()).toBe(false);
});

test("a page rendered mid-run of a PR body run follows its turn without a click", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();
  await beat();

  // The run ended: its panel is read again, and the page is not.
  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([after.panel]);
  expect(page.agents.innerHTML).toBe(after.button);
  expect(page.reloads).toEqual([]);
});

test("a page rendered mid-run of a conflict resolution follows that turn too", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/resolve-conflicts");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();
  await beat();

  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([after.panel]);
  expect(page.reloads).toEqual([]);
});

test("a second run of the same kind is followed, because the first one ended", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();
  // The owner starts the same run again: the page comes back with its turn going.
  page.rerender();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();
  await beat();

  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`, `GET ${before.runs[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toHaveLength(2);
  await beat(); // nothing is busy on the panel the swap put there: the follow stops
});

test("a finished turn starts nothing on its own: only a click reads a page again", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await flush();
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown);
  const asked: string[] = [];
  scripted(asked, {});

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();

  expect(asked).toEqual([]);
  expect(page.reloads).toEqual([]);
  expect(page.failing()[0]?.gone).toBe(false);
});

test("a panel showing both a running Thread and a running session keeps one poll", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "What does it add?");
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const ended = await shownOf(item.render());
  const page = fakePage(before, ended);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "running" }) }, { ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.poll}`]: [{ ok: true, json: async () => ({ state: "running" }) }],
    [`GET ${before.swap}`]: [swapAnswer(ended)],
  });

  void follow();
  await flush();

  // Both are busy, and each route is asked once: a panel is one poll, not one per thing it shows.
  expect(before.state).toBe("running");
  expect(before.runs).toHaveLength(1);
  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.poll}`]);

  // The run ended: the swap stops the follow.
  await beat();
  await beat();
  expect(page.parsed).toEqual([ended.panel]);
});

test("a session ending swaps the panel", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  void follow();
  await flush();

  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([after.panel]);
  expect(page.agents.innerHTML).toBe(after.button);

  // Nothing is busy on the panel the swap put there, so the follow stops.
  await beat();
  expect(asked).toHaveLength(2);
});

test("a call the run makes swaps the panel while its turn still runs", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, [before, before, after]);
  const asked: string[] = [];
  const going = (calls: number) => ({ ok: true, json: async () => ({ status: "running", activity: calls }) });
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [going(1), going(1), going(2), { ok: true, json: async () => ({ status: "done", activity: 2 }) }],
    [`GET ${before.swap}`]: [swapAnswer(before), swapAnswer(before), swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();

  // The first beat has no count yet, so it reads the page again: every call the run has is shown.
  expect(page.parsed).toEqual([before.panel]);
  await beat();
  // The count held: the same panel stays, though the run still says it is going.
  expect(page.parsed).toEqual([before.panel]);
  await beat();
  // One more call, and the status still says running: the panel is read again and swapped.
  expect(page.parsed).toEqual([before.panel, before.panel]);
  await beat();
  // The run ended, and the swap puts a panel with nothing going on the page.
  expect(page.parsed).toEqual([before.panel, before.panel, after.panel]);
  const reads = asked.length;
  await beat();
  // Nothing on that panel is busy: the follow stops, and asks nothing more.
  expect(asked).toHaveLength(reads);
});

test("a Thread's next call swaps the panel while its turn still runs", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "What does it add?");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, [before, before, after]);
  const asked: string[] = [];
  const going = (calls: number) => ({
    ok: true,
    json: async () => ({ state: "running", activity: Array.from({ length: calls }, () => ({})) }),
  });
  scripted(asked, {
    [`GET ${before.poll}`]: [going(1), going(1), going(2), { ok: true, json: async () => ({ state: "done", activity: [] }) }],
    [`GET ${before.swap}`]: [swapAnswer(before), swapAnswer(before), swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();

  expect(before.state).toBe("running");
  // The first beat has no count yet, so it reads the page again.
  expect(page.parsed).toEqual([before.panel]);
  await beat();
  // The count held: the same panel stays, though the turn still says it is going.
  expect(page.parsed).toEqual([before.panel]);
  await beat();
  // A call landed under the same state: the count alone is what the swap answers.
  expect(page.parsed).toEqual([before.panel, before.panel]);
  await beat();
  // The turn ended, and the swap puts a panel with nothing going on the page.
  expect(page.parsed).toEqual([before.panel, before.panel, after.panel]);
  const reads = asked.length;
  await beat();
  // Nothing on that panel is busy: the follow stops, and asks nothing more.
  expect(asked).toHaveLength(reads);
});

test("a panel that is not busy starts no poll", async () => {
  jest.useFakeTimers();
  const item = staged(yields([]));
  const idle = await shownOf(item.render());
  const page = fakePage(idle, idle);
  const asked: string[] = [];
  scripted(asked, {});

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();
  await beat();

  expect(idle.state).toBe("idle");
  expect(asked).toEqual([]);
});

test("the ✕ dismisses a finished run and takes its turn away", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await flush();
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown);
  const asked: string[] = [];
  const questions = confirming(true);
  scripted(asked, { [`DELETE ${shown.failed[0]}`]: [{ ok: true }] });

  installAgentPanel();
  page.listeners.get("click")?.({ target: clicked(page.failing()[0]!) });
  await flush();

  // The run's record and its resume command go with the turn, so the owner is asked first.
  expect(questions).toEqual(["Dismiss this run? Its record and resume command will be deleted."]);
  expect(asked).toEqual([`DELETE ${shown.failed[0]}`]);
  expect(page.failing()).toEqual([]);
  expect(page.reloads).toEqual([]);
});

test("a dismissal the owner cancels deletes nothing and keeps the turn", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await flush();
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown);
  const asked: string[] = [];
  const questions = confirming(false);
  scripted(asked, { [`DELETE ${shown.failed[0]}`]: [{ ok: true }] });

  installAgentPanel();
  page.listeners.get("click")?.({ target: clicked(page.failing()[0]!) });
  await flush();

  expect(questions).toEqual(["Dismiss this run? Its record and resume command will be deleted."]);
  expect(asked).toEqual([]);
  expect(page.failing()[0]?.gone).toBe(false);
  expect(page.reloads).toEqual([]);
});

test("a run the server still calls running keeps its turn when the ✕ is refused", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await flush();
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown);
  const asked: string[] = [];
  confirming(true);
  scripted(asked, {
    [`DELETE ${shown.failed[0]}`]: [{ ok: false, text: async () => "a resolve-conflicts run is still going for this pull request" }],
  });

  installAgentPanel();
  page.listeners.get("click")?.({ target: clicked(page.failing()[0]!) });
  await flush();

  expect(asked).toEqual([`DELETE ${shown.failed[0]}`]);
  expect(page.failing()[0]?.gone).toBe(false);
});

test("the Stop under a running Thread POSTs its own route and reads the panel again", async () => {
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "What does it add?");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const ended = await shownOf(item.render());
  const page = fakePage(before, ended);
  const asked: string[] = [];
  scripted(asked, { [`POST ${before.threadStop}`]: [{ ok: true }], [`GET ${before.swap}`]: [swapAnswer(ended)] });

  expect(before.state).toBe("running");
  installAgentPanel();
  page.listeners.get("click")?.({ target: stopClicked(before.threadStop!) });
  await flush();

  // No question first: the owner asked for the run to end, and the panel shows what the server says now.
  expect(asked).toEqual([`POST ${before.threadStop}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([ended.panel]);
});

test("a Stop on a run that already ended still reads the panel again", async () => {
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const ended = await shownOf(item.render());
  const page = fakePage(before, ended);
  const asked: string[] = [];
  // Nothing is running any more, so the route refuses; the page still shows what is left.
  scripted(asked, {
    [`POST ${before.stops[0]}`]: [{ ok: false, status: 409, text: async () => "a pr-body run is not going for this pull request" }],
    [`GET ${before.swap}`]: [swapAnswer(ended)],
  });

  expect(before.stops).toHaveLength(1);
  installAgentPanel();
  page.listeners.get("click")?.({ target: stopClicked(before.stops[0]!) });
  await flush();

  expect(asked).toEqual([`POST ${before.stops[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([ended.panel]);
});

test("dismissing the last failed run takes the failed dot off the Agent buttons", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await flush();
  const shown = await shownOf(item.render());
  const page = fakePage(shown, shown);
  confirming(true);
  scripted([], { [`DELETE ${shown.failed[0]}`]: [{ ok: true }] });

  installAgentPanel();
  page.listeners.get("click")?.({ target: clicked(page.failing()[0]!) });
  await flush();

  // Both copies of the button wear the dot, and both lose it with the last run of its tone.
  expect(shown.dots).toBe(2);
  expect(page.dots.every((dot) => dot.gone)).toBe(true);
});

test("the failed dot stays while another failed run is still on the page", async () => {
  const item = staged(failedRun());
  await startCommand(item, "/update-pr-body");
  await startCommand(item, "/resolve-conflicts");
  await flush();
  const shown = await shownOf(item.render());
  expect(shown.failed).toHaveLength(2);
  const page = fakePage(shown, shown);
  confirming(true);
  scripted([], { [`DELETE ${shown.failed[0]}`]: [{ ok: true }] });

  installAgentPanel();
  page.listeners.get("click")?.({ target: clicked(page.failing()[0]!) });
  await flush();

  expect(page.failing()).toHaveLength(1);
  expect(page.dots.every((dot) => !dot.gone)).toBe(true);
});

test("a poll the server cannot answer asks again, and a Thread that moved is swapped in place", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "What does it add?");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.poll}`]: [{ ok: false }, { ok: true, json: async () => ({ state: "idle" }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  void follow();
  await flush();

  // The failed poll said nothing about the Thread: the page stays as it is, and the loop waits its beat.
  expect(asked).toEqual([`GET ${before.poll}`]);
  expect(page.swapped).toEqual([]);

  await beat();

  // The Thread moved: the panel is read again, and the whole page is not.
  expect(asked).toEqual([`GET ${before.poll}`, `GET ${before.poll}`, `GET ${before.swap}`]);
  expect(page.swapped).toHaveLength(1);
  expect(page.parsed).toEqual([after.panel]);
  expect(page.agents.innerHTML).toBe(after.button);
  expect(page.reloads).toEqual([]);

  // Nothing is busy on the panel the swap put there.
  await beat();
  expect(asked).toHaveLength(3);
});

test("a swap the server refused changes nothing, and the poll that saw the move asks again", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "What does it add?");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.poll}`]: [{ ok: true, json: async () => ({ state: "running" }) }, { ok: true, json: async () => ({ state: "idle" }) }],
    [`GET ${before.swap}`]: [{ ok: false }, swapAnswer(after)],
  });

  void follow();
  await flush();
  await beat();

  // The swap was refused: nothing went in, and the loop keeps asking rather than stopping there.
  expect(asked).toEqual([`GET ${before.poll}`, `GET ${before.poll}`, `GET ${before.swap}`]);
  expect(page.swapped).toEqual([]);
  expect(page.parsed).toEqual([]);

  await beat();

  expect(asked).toEqual([`GET ${before.poll}`, `GET ${before.poll}`, `GET ${before.swap}`, `GET ${before.poll}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([after.panel]);
  await beat(); // nothing is busy on the panel the swap put there: the follow stops
});

test("a follow's first beat swaps in the calls the page never showed", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, after);
  const asked: string[] = [];
  // Two calls landed between the page's render and this beat, so the page shows neither.
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "running", activity: 2 }) }],
    [`GET ${before.swap}`]: [swapAnswer(after)],
  });

  installAgentPanel();
  page.listeners.get("DOMContentLoaded")?.(undefined);
  await flush();

  // The first beat has no count of its own to compare against, so it reads the page again.
  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`]);
  expect(page.parsed).toEqual([after.panel]);
  await beat(); // nothing is busy on the panel the swap put there: the follow stops
});

test("a swap the server refused is asked for again while the count stays grown", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  run.finish();
  await flush();
  const after = await shownOf(item.render());
  const page = fakePage(before, [before, after]);
  const asked: string[] = [];
  const going = (calls: number) => ({ ok: true, json: async () => ({ status: "running", activity: calls }) });
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [going(1), going(2), going(2)],
    [`GET ${before.swap}`]: [swapAnswer(before), { ok: false }, swapAnswer(after)],
  });

  void follow();
  await flush();

  // The first beat reads the page again, and its count is the one this follow remembers.
  expect(page.parsed).toEqual([before.panel]);
  expect(asked).toEqual([`GET ${before.runs[0]}`, `GET ${before.swap}`]);

  await beat();

  // One more call landed, and the swap that would show it was refused: nothing went in.
  expect(asked).toEqual([
    `GET ${before.runs[0]}`,
    `GET ${before.swap}`,
    `GET ${before.runs[0]}`,
    `GET ${before.swap}`,
  ]);
  expect(page.parsed).toEqual([before.panel]);

  await beat();

  // The count is the one the refused swap would have shown, and the beat asks for it again.
  expect(page.parsed).toEqual([before.panel, after.panel]);
  await beat(); // nothing is busy on the panel the swap put there: the follow stops
  expect(asked).toHaveLength(6);
});

test("a swap the send did not cause keeps the composer's text, caret, focus and the page's fold", async () => {
  const item = staged(yields([]));
  const idle = await shownOf(item.render());
  const page = fakePage(idle, idle, { text: "half a question", caret: [4, 9], focused: true, folded: true });
  scripted([], { [`GET ${idle.swap}`]: [swapAnswer(idle)] });

  await refreshAgentPanel();

  expect(page.swapped).toHaveLength(1);
  // The server renders the fold a load starts at; the page keeps the fold it has.
  expect(page.folded()).toBe(true);
  expect(page.fresh.value).toBe("half a question");
  expect(page.fresh.caret).toEqual([4, 9]);
  expect(page.fresh.focused).toBe(true);
});

test("a swap puts back the Activity folds the owner opened, and only those the new panel holds", async () => {
  const item = staged(yields([]));
  const idle = await shownOf(item.render());
  const page = fakePage(idle, idle, {
    activity: { open: ["thread:100", "thread:200"], fresh: ["thread:100", "thread:200", "thread:300"] },
  });
  scripted([], { [`GET ${idle.swap}`]: [swapAnswer(idle)] });

  await refreshAgentPanel();

  const [before, after] = page.activity();
  // The owner left two folds open; the swap reopens those, and one they never opened stays folded.
  expect(before?.map((one) => one.open)).toEqual([true, true]);
  expect(after?.map((one) => [one.dataset["activityKey"], one.open])).toEqual([
    ["thread:100", true],
    ["thread:200", true],
    ["thread:300", false],
  ]);
});

test("a swap starts following what the new panel shows as busy", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const runItem = staged(run.script);
  await startCommand(runItem, "/update-pr-body");
  const before = await shownOf(runItem.render());
  run.finish();
  await flush();
  // The panel the swap puts in its place: a Thread mid-turn, and its end after that.
  const thread = heldRun();
  const threadItem = staged(thread.script);
  await startMessage(threadItem, "What does it add?");
  const swapped = await shownOf(threadItem.render());
  thread.finish();
  await flush();
  const ended = await shownOf(threadItem.render());
  const page = fakePage(before, [swapped, ended]);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [{ ok: true, json: async () => ({ status: "done" }) }],
    [`GET ${before.swap}`]: [swapAnswer(swapped), swapAnswer(ended)],
    [`GET ${swapped.poll}`]: [{ ok: true, json: async () => ({ state: "running" }) }, { ok: true, json: async () => ({ state: "idle" }) }],
  });

  void follow();
  await flush();
  await beat();
  await beat();
  await beat();

  // A run going ends, and the panel that arrives carries a Thread going: it is followed to its end.
  expect(asked).toEqual([
    `GET ${before.runs[0]}`,
    `GET ${before.swap}`,
    `GET ${swapped.poll}`,
    `GET ${swapped.poll}`,
    `GET ${before.swap}`,
  ]);
  expect(page.parsed).toEqual([swapped.panel, ended.panel]);
});

test("swaps while the run goes leave one poll, not one per swap", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startCommand(item, "/update-pr-body");
  const before = await shownOf(item.render());
  const idle = await shownOf(staged(yields([])).render());
  const page = fakePage(before, [before, before, idle]);
  const asked: string[] = [];
  scripted(asked, {
    [`GET ${before.runs[0]}`]: [
      { ok: true, json: async () => ({ status: "running" }) },
      { ok: true, json: async () => ({ status: "running" }) },
      { ok: true, json: async () => ({ status: "done" }) },
    ],
    [`GET ${before.swap}`]: [swapAnswer(before), swapAnswer(before), swapAnswer(idle)],
  });

  void follow();
  await flush();
  // Two swaps land under the poll the run's turn already started.
  await refreshAgentPanel();
  await refreshAgentPanel();
  asked.length = 0;

  await beat();

  // One run is one poll: the swaps add no loop of their own to the one already asking.
  expect(asked).toEqual([`GET ${before.runs[0]}`]);
  expect(page.parsed).toHaveLength(2);

  // The run ends: the last swap puts a panel with nothing going on the page, and the follow stops.
  await beat();
  await beat();
  expect(page.parsed).toHaveLength(3);
});

test("a load opens at the newest turn, and a reader's place up the history survives it", async () => {
  const store = new Map<string, string>();
  globals["sessionStorage"] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  const scrolled: Array<() => void> = [];
  const body = {
    scrollTop: 0,
    scrollHeight: 900,
    clientHeight: 300,
    addEventListener: (type: string, handler: () => void) => {
      if (type === "scroll") scrolled.push(handler);
    },
  };
  const scroll = (): void => {
    for (const one of scrolled) one();
  };
  const idle = await shownOf(staged(yields([])).render());
  fakePage(idle, idle, { body });
  const key = `forge-thread-scroll:${idle.dataset["thread"] ?? ""}`;

  mountAgentPanel();
  expect(body.scrollTop).toBe(900); // the newest turn, as a chat opens

  // The owner goes up the history: the place is kept for the load the next poll causes.
  body.scrollTop = 400;
  scroll();
  expect(store.get(key)).toBe("400");

  // A fresh page renders the conversation at its top, and the load puts the reader back.
  body.scrollTop = 0;
  mountAgentPanel();
  expect(body.scrollTop).toBe(400);

  // Back at the newest turn there is nothing to keep.
  body.scrollTop = 600;
  scroll();
  expect(store.has(key)).toBe(false);
});
