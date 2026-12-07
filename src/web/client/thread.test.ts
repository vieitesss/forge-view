// The Agent Panel's composer from the page: a message the owner sends is POSTed, and what the panel
// does with the answer is read back. The page here is the shared fake (client/agent-panel.fixture.ts),
// built from the server's own markup — `createAgentPanel(...).parts(...)` — so an attribute or a
// command route renamed there fails these tests instead of drifting.

import { afterEach, expect, jest, test } from "bun:test";

import { yields } from "../../agent/fake-runner.ts";
import type { ItemDetail } from "../../github/index.ts";
import type { ThreadCommand } from "../thread.ts";
import { detail, fullItem } from "../agent-panel.fixture.ts";
import { refreshAgentPanel } from "./agent-panel.ts";
import {
  clearAgentPanel,
  fakePage,
  flush,
  heldRun,
  NUMBER,
  REPO,
  scripted,
  shownOf,
  staged,
  startMessage,
  swapAnswer,
  type StagedPage,
} from "./agent-panel.fixture.ts";
import { readMessage, send } from "./thread.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  jest.useRealTimers();
  clearAgentPanel();
  for (const name of ["document", "fetch", "getComputedStyle", "location", "sessionStorage"]) delete globals[name];
});

/** The routes the server's markup names for the Item every test here stages. */
const THREAD = "/api/thread/acme/app/5";
const SWAP = "/api/agent-panel/acme/app/5";

/** A textarea as the page holds one, on its way through `send`. */
const box = (page: ReturnType<typeof fakePage>) => page.old as unknown as HTMLTextAreaElement;

/**
 * A page holding the server's Agent Panel, with the text the owner typed in its composer, and the
 * markup it was built from. The panel is the Item's own: an issue whose page offers Implement, or
 * the owner's conflicting PR, exactly as the server renders it.
 */
async function composer(text: string, page: StagedPage = {}) {
  const item = staged(yields([]), page);
  const shown = await shownOf(item.render());
  const held = fakePage(shown, shown, { text });
  return { page: held, shown, input: box(held), note: held.note };
}

/** The Item whose page offers Implement: an open issue, with a directory to open the manager in. */
const issue = (): ItemDetail =>
  detail(REPO, NUMBER, {
    item: fullItem(REPO, NUMBER, { kind: "issue", state: "OPEN", author: "owner" }),
    headRefName: null,
    baseRefName: null,
    viewerDidAuthor: false,
  });

/** The commands one Item's panel carries: its body run, and the manager for its issue. */
const BODY_RUN: ThreadCommand = { command: "/update-pr-body", path: "/api/agent/pr-body/acme/app/5" };
const IMPLEMENT: ThreadCommand = { command: "/implement", path: "/api/implement/acme/app/5", opens: "/Users/owner/work/home" };
const COMMANDS: ThreadCommand[] = [BODY_RUN, IMPLEMENT];

test("a message that is exactly one of the Item's commands is that command", () => {
  expect(readMessage("/update-pr-body", COMMANDS)).toEqual({ kind: "command", command: BODY_RUN });
  // The whole message, so only the field's own spaces around it are trimmed.
  expect(readMessage("  /implement ", COMMANDS)).toEqual({ kind: "command", command: IMPLEMENT });
});

test("a command the Item carries, with words after it, is that command with words it never takes", () => {
  const said = readMessage("/update-pr-body and then some", COMMANDS);
  expect(said).toEqual({ kind: "extra", command: BODY_RUN });
  expect(readMessage("/update-pr-body please", COMMANDS)).toEqual({ kind: "extra", command: BODY_RUN });
});

test("an unknown word, or one this Item does not carry, is answered here", () => {
  expect(readMessage("/nope", COMMANDS)).toEqual({ kind: "unknown", name: "/nope" });
  // Handoff is not built yet, so an Item carries none: typing it starts nothing.
  expect(readMessage("/handoff", COMMANDS)).toEqual({ kind: "unknown", name: "/handoff" });
  expect(readMessage("/handoff", [])).toEqual({ kind: "unknown", name: "/handoff" });
});

test("anything else is words for the Thread", () => {
  expect(readMessage("What does it add?", COMMANDS)).toEqual({ kind: "text" });
  expect(readMessage("what about /update-pr-body", COMMANDS)).toEqual({ kind: "text" });
});

test("/implement POSTs its route once and says where it opened", async () => {
  const { input, note } = await composer("/implement", {
    item: issue(),
    implementation: { label: "work-278", directory: "/Users/owner/work/home" },
  });
  const asked: string[] = [];
  scripted(asked, { [`POST ${IMPLEMENT.path}`]: [{ ok: true, json: async () => ({ label: "work-278" }) }] });

  await send(input);

  expect(asked).toEqual([`POST ${IMPLEMENT.path}`]);
  expect(note.textContent).toBe("Opened in Rex: work-278, in /Users/owner/work/home");
});

test("a command that opened a session empties the box it was sent from", async () => {
  const { input } = await composer("/implement", {
    item: issue(),
    implementation: { label: "work-278", directory: "/Users/owner/work/home" },
  });
  scripted([], { [`POST ${IMPLEMENT.path}`]: [{ ok: true, json: async () => ({ label: "work-278" }) }] });

  await send(input);

  expect(input.value).toBe("");
  expect(input.readOnly).toBe(false);
});

test("/implement the server refused says why and keeps the words to try again", async () => {
  const { input, note } = await composer("/implement", {
    item: issue(),
    implementation: { label: "work-278", directory: "/Users/owner/work/home" },
  });
  const asked: string[] = [];
  scripted(asked, { [`POST ${IMPLEMENT.path}`]: [{ ok: false, text: async () => "rex is not running" }] });

  await send(input);

  expect(asked).toEqual([`POST ${IMPLEMENT.path}`]);
  expect(note.textContent).toBe("rex is not running");
  expect(input.value).toBe("/implement");
  expect(input.readOnly).toBe(false);
});

test("a command with words after it says it takes none, and starts nothing", async () => {
  const { input, note } = await composer("/update-pr-body please");
  const asked: string[] = [];
  scripted(asked, {});

  await send(input);

  expect(asked).toEqual([]);
  expect(note.textContent).toBe("/update-pr-body takes no text after it.");
  expect(input.value).toBe("/update-pr-body please");
});

test("a sent message swaps the Agent Panel in place instead of reloading the page", async () => {
  const { page, shown } = await composer("What does it add?");
  const asked: string[] = [];
  scripted(asked, { [`POST ${shown.poll}/messages`]: [{ ok: true }], [`GET ${shown.swap}`]: [swapAnswer(shown)] });

  await send(box(page));

  expect(asked).toEqual([`POST ${THREAD}/messages`, `GET ${SWAP}`]);
  expect(page.parsed).toEqual([shown.panel]);
  expect(page.agents.innerHTML).toBe(shown.button);
  expect(page.reloads).toEqual([]);
  // The message went, so the swap never puts the sent words back in the composer.
  expect(page.fresh.value).toBe("");
});

test("a command that runs on the page swaps the panel too, and never the page", async () => {
  const { page, shown } = await composer("/update-pr-body");
  const asked: string[] = [];
  scripted(asked, { [`POST ${BODY_RUN.path}`]: [{ ok: true }], [`GET ${shown.swap}`]: [swapAnswer(shown)] });

  await send(box(page));

  expect(asked).toEqual([`POST ${BODY_RUN.path}`, `GET ${SWAP}`]);
  expect(page.parsed).toEqual([shown.panel]);
  expect(page.reloads).toEqual([]);
  // The command went: its words are not in the box the swap carries over.
  expect(page.fresh.value).toBe("");
});

test("a message or a command the server refused keeps its words and swaps nothing", async () => {
  const { page, shown } = await composer("What does it add?");
  const asked: string[] = [];
  scripted(asked, { [`POST ${shown.poll}/messages`]: [{ ok: false, text: async () => "a turn is going" }] });

  await send(box(page));

  expect(asked).toEqual([`POST ${THREAD}/messages`]);
  expect(page.old.value).toBe("What does it add?");
  expect(page.old.readOnly).toBe(false);
  expect(page.swapped).toEqual([]);
});

/** The Item's page once a held run has started its turn: the same markup, with the Thread running. */
test("a Thread that is running takes the owner's words, and sending them waits", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "the next question");
  const shown = await shownOf(item.render());
  expect(shown.state).toBe("running");
  const page = fakePage(shown, shown, { text: "the next question" });
  const asked: string[] = [];
  scripted(asked, { [`GET ${shown.swap}`]: [swapAnswer(shown)] });

  // A swap in the middle of the turn, the run answering: the words stay, and the button stays off.
  await refreshAgentPanel();
  expect(page.fresh.value).toBe("the next question");
  expect(page.fresh.button.disabled).toBe(true);

  // Enter sends nothing, in the box that was there and in the one the swap put in its place.
  await send(page.fresh as unknown as HTMLTextAreaElement);
  await send(box(page));

  expect(asked).not.toContain(`POST ${THREAD}/messages`);
  expect(page.fresh.value).toBe("the next question");
  expect(page.old.value).toBe("the next question");
});

test("the same words send once the turn is over", async () => {
  const { page, shown } = await composer("the next question");
  const asked: string[] = [];
  scripted(asked, { [`POST ${shown.poll}/messages`]: [{ ok: true }], [`GET ${shown.swap}`]: [swapAnswer(shown)] });

  await send(box(page));

  expect(asked).toEqual([`POST ${THREAD}/messages`, `GET ${SWAP}`]);
  // The message went, so the swap never puts the sent words back in the composer.
  expect(page.fresh.value).toBe("");
});

test("a message whose swap the server refused leaves the box open for the turn it started", async () => {
  jest.useFakeTimers();
  const { page, shown } = await composer("what does it add?");
  const asked: string[] = [];
  scripted(asked, {
    [`POST ${shown.poll}/messages`]: [{ ok: true }],
    [`GET ${shown.swap}`]: [{ ok: false }],
    [`GET ${shown.poll}`]: [{ ok: true, json: async () => ({ state: "running" }) }],
  });

  await send(box(page));
  await flush();

  // The message went and the swap did not: the box the turn runs past takes the owner's typing.
  expect(page.old.value).toBe("");
  expect(page.old.readOnly).toBe(false);
  expect(page.old.button.disabled).toBe(true);

  // The turn the message started is still what a send waits for, so the next words stay put.
  page.old.value = "and then?";
  await send(box(page));
  expect(asked.filter((one) => one === `POST ${THREAD}/messages`)).toHaveLength(1);
  expect(page.old.value).toBe("and then?");
});

test("a swap that ends the turn keeps the text, caret and focus typed while it ran", async () => {
  jest.useFakeTimers();
  const run = heldRun();
  const item = staged(run.script);
  await startMessage(item, "the next question");
  const running = await shownOf(item.render());
  run.finish();
  await flush();
  const ended = await shownOf(item.render());
  expect(ended.state).toBe("idle");
  // The page the run went under: the markup mid-turn, and the markup the swap will put in its place.
  const page = fakePage(running, [ended, ended], { text: "the next question", caret: [4, 9], focused: true });
  const asked: string[] = [];
  scripted(asked, {
    [`POST ${running.poll}/messages`]: [{ ok: true }],
    [`GET ${running.swap}`]: [swapAnswer(ended), swapAnswer(ended)],
  });

  await refreshAgentPanel();

  // The turn ended under the owner's hands: what they typed, where the caret was, and the focus stay.
  expect(page.fresh.value).toBe("the next question");
  expect(page.fresh.caret).toEqual([4, 9]);
  expect(page.fresh.focused).toBe(true);
  expect(page.fresh.button.disabled).toBe(false);

  // And the turn being over, the same words send.
  await send(page.fresh as unknown as HTMLTextAreaElement);
  expect(asked).toEqual([`GET ${SWAP}`, `POST ${THREAD}/messages`, `GET ${SWAP}`]);
});
