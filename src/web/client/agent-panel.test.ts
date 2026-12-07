// The Agent Panel module on its own: the fold and its chord, the swap, the one follow and the one
// mount step, driven by a fake page. Every route, state and turn that page carries is read from the
// server's own markup — `createAgentPanel(...).parts(...)` — so an attribute renamed there fails
// here instead of drifting.

import { afterEach, expect, jest, test } from "bun:test";

import type { AgentEvent } from "../../agent/index.ts";
import { fakeRunner, removeScratch, yields, type Script } from "../../agent/fake-runner.ts";
import { fakeClock } from "../../fake-clock.ts";
import type { FullItem, ItemDetail, ListedPR } from "../../github/index.ts";
import { fakeRex } from "../../implement/fake-rex.ts";
import type { Poller } from "../../poller/index.ts";
import { openStore, type Store } from "../../store/index.ts";
import { createAgentPanel, type AgentPanel } from "../agent-panel.ts";
import { follow, installAgentPanel, mountAgentPanel, refreshAgentPanel, threadKey, type ThreadKeyContext } from "./agent-panel.ts";

const globals = globalThis as unknown as Record<string, unknown>;

/** Every store a test opened: one test can stage the same Item mid-run and again once it ended. */
const opened: Store[] = [];

afterEach(() => {
  jest.useRealTimers();
  for (const one of opened.splice(0)) one.close();
  removeScratch();
  for (const name of ["document", "confirm", "fetch", "getComputedStyle", "sessionStorage"]) delete globals[name];
});

/** Enough microtask turns for a poll's answer and the swap it causes to land. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** One beat of the follow: the reads it makes, the swap they cause and what the swap starts. */
const beat = async (): Promise<void> => {
  jest.advanceTimersByTime(1000);
  await flush();
};

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<ThreadKeyContext> = {}) =>
  threadKey({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    composing: false,
    repeat: false,
    typing: false,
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

const pr = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

/** An Item as its own page carries it: a listing's fields, plus GitHub's HTML for the body. */
const fullItem = (repo: string, number: number, extra: Partial<ListedPR> & { bodyHTML?: string } = {}): FullItem => {
  const item = pr(repo, number, extra);
  return { ...item, bodyHTML: `<p>${item.body}</p>`, ...extra };
};

/** An Item's detail as the store keeps it: the Item every panel decision reads. */
const detail = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item: fullItem(repo, number, { title: "Add the widget", body: "Widget **body**", author: "alice" }),
  headRefName: "widget",
  baseRefName: "main",
  viewerDidAuthor: true,
  isCrossRepository: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
  ...extra,
});

/** The PR the panel is about: the owner's own, open, `widget` conflicting with `main`. */
const conflictedPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(repo, number, {
    item: fullItem(repo, number, { author: "owner" }),
    merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false },
    ...extra,
  });

/** A poller that never reaches GitHub: the panel's routes read the Item before a write and at an end. */
const fakePoller = (): Pick<Poller, "refreshItem"> => ({ refreshItem: async () => true });

const REPO = "acme/app";
const NUMBER = 5;

/** The app's own origin: a real browser POST reaches a loopback Host and names it in Origin. */
const HERE = "http://127.0.0.1:4747";

/** A path as the server hands it over: its segments, decoded. */
const segments = (path: string): string[] => path.split("/").filter(Boolean).map(decodeURIComponent);

/** The panel's answer to one request; a path no route owns is a bug in the test, not a 404. */
const answer = (panel: AgentPanel, request: Request, path: string): Promise<Response> => {
  const sent = panel.route(request, segments(path));
  if (sent === null) throw new Error(`the panel owns no route for ${request.method} ${path}`);
  return sent;
};

const post = (panel: AgentPanel, path: string) =>
  answer(panel, new Request(`${HERE}${path}`, { method: "POST", headers: { origin: HERE } }), path);

const postJson = (panel: AgentPanel, path: string, body: unknown) =>
  answer(
    panel,
    new Request(`${HERE}${path}`, {
      method: "POST",
      headers: { origin: HERE, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    path,
  );

/** The Agent button and the Agent Panel as an Item's page renders them, and how the page opens. */
interface Rendered {
  button: string;
  panel: string;
  folded: boolean;
}

/** An Item whose page holds an Agent Panel, and the run the test's script drives it through. */
interface Staged {
  store: Store;
  panel: AgentPanel;
  render: () => Rendered;
}

/**
 * The Item and its Agent Panel as the server renders them: the store, the panel and the script the
 * run follows, so what a test puts on its page is the server's markup and never a copy of it.
 */
function staged(script: Script): Staged {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  opened.push(store);
  const panel = createAgentPanel({
    store,
    poller: fakePoller(),
    agentRunner: fakeRunner(script),
    clock,
    implementation: () => null,
    rexRunner: fakeRex({}).runner,
  });
  store.track(REPO);
  store.putItem(REPO, NUMBER, conflictedPr(REPO, NUMBER));
  const render = (): Rendered => {
    const item = store.getItem(REPO, NUMBER)?.value;
    if (item === undefined) throw new Error(`the store holds no Item ${REPO}#${NUMBER}`);
    const parts = panel.parts(item);
    return { button: String(parts.button), panel: String(parts.panel), folded: parts.folded };
  };
  return { store, panel, render };
}

/** A run the test holds open, so the same Item renders mid-run and again once it ended. */
const heldRun = (end: AgentEvent = { type: "result", text: "rewrote the body" }) => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const script: Script = async function* () {
    await gate;
    yield end;
  };
  return { script, finish: () => release() };
};

/** A run that ends at once, so its turn is on the page before any poll starts. */
const failedRun = (): Script => yields([{ type: "error", message: "the run refused to write" }]);

/** Sends one of the Item's commands from the route its own markup carries, as the composer does. */
async function startCommand(item: Staged, command: string): Promise<void> {
  const route = routeOf(item.render().panel, command);
  const response = await post(item.panel, route);
  if (response.status !== 202) throw new Error(`${command} answered ${response.status}`);
  await flush();
}

/** Sends the owner's words on the Thread's own route, as the composer's Enter does. */
async function startMessage(item: Staged, text: string): Promise<void> {
  const { poll } = await shownOf(item.render());
  const response = await postJson(item.panel, `${poll}/messages`, { text });
  if (response.status !== 202) throw new Error(`the Thread answered ${response.status}`);
  await flush();
}

/** Every attribute of each element the server's markup carries for one selector. */
async function elements(markup: string, selector: string): Promise<Array<Map<string, string>>> {
  const found: Array<Map<string, string>> = [];
  await new HTMLRewriter()
    .on(selector, {
      element(element) {
        found.push(new Map(element.attributes));
      },
    })
    .transform(new Response(markup))
    .arrayBuffer();
  return found;
}

/** The `data-*` attributes of one element, named as the DOM's `dataset` names them. */
const datasetOf = (attributes: Map<string, string>): Record<string, string> => {
  const dataset: Record<string, string> = {};
  for (const [name, value] of attributes) {
    if (!name.startsWith("data-")) continue;
    dataset[name.slice("data-".length).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  return dataset;
};

/** What a rendered panel says about itself: the routes and state its markup names, and its turns. */
interface Shown extends Rendered {
  /** `data-thread-poll`: the route the Thread's state is read from. */
  poll: string;
  /** `data-thread-swap`: the route the panel is read again from. */
  swap: string;
  /** `data-thread-state`: where the Thread stands. */
  state: string;
  /** Every attribute the panel's own element carries, as the page's `dataset` reads them. */
  dataset: Record<string, string>;
  /** The route of each turn the markup shows running, in the order it renders them. */
  runs: string[];
  /** The route of each turn the markup shows failed. */
  failed: string[];
  /** The route the composer's Stop POSTs to, or null when the Thread carries none. */
  threadStop: string | null;
  /** The route of each Stop button the markup shows on a running turn, in the order it renders them. */
  stops: string[];
  /** How many Agent buttons the markup gives the failed run's dot. */
  dots: number;
}

/** Reads a rendered panel the way the client does: off its own markup. */
async function shownOf(rendered: Rendered): Promise<Shown> {
  const { panel, button } = rendered;
  const [root] = await elements(panel, "#agent-panel");
  if (!root) throw new Error("the server rendered no Agent Panel");
  const dataset = datasetOf(root);
  const poll = dataset["threadPoll"];
  const swap = dataset["threadSwap"];
  const state = dataset["threadState"];
  if (!poll || !swap || !state) throw new Error("the Agent Panel names no Thread route or state");
  const routeOf = (attributes: Map<string, string>, what: string): string => {
    const path = datasetOf(attributes)["agentSession"];
    if (!path) throw new Error(`a ${what} turn names no route`);
    return path;
  };
  const runs = await elements(panel, ".thread-run.running[data-agent-session]");
  const failed = await elements(panel, ".thread-run.failed[data-agent-session]");
  const [composerStop] = await elements(panel, "[data-thread-stop]");
  const stops = (await elements(panel, "[data-agent-stop]")).map((attributes) => datasetOf(attributes)["agentStop"] ?? "");
  const dots = (await elements(panel, '.thread-dot[aria-label="Agent Session failed"]')).length +
    (await elements(button, '.thread-dot[aria-label="Agent Session failed"]')).length;
  return {
    ...rendered,
    poll,
    swap,
    state,
    dataset,
    runs: runs.map((attributes) => routeOf(attributes, "running")),
    failed: failed.map((attributes) => routeOf(attributes, "failed")),
    threadStop: composerStop === undefined ? null : (datasetOf(composerStop)["threadStop"] ?? null),
    stops,
    dots,
  };
}

/** The commands the rendered panel's composer carries, as the hidden data under it names them. */
const carried = (panel: string): Array<{ command: string; path: string }> =>
  [...panel.matchAll(/<span data-thread-command="([^"]+)" data-thread-post="([^"]+)"(?: data-thread-opens="([^"]+)")?><\/span>/g)].map(
    (match) => ({ command: match[1] ?? "", path: match[2] ?? "" }),
  );

/** The route the rendered panel carries for one command, or a test's own bug. */
const routeOf = (panel: string, command: string): string => {
  const one = carried(panel).find((each) => each.command === command);
  if (!one) throw new Error(`the panel carries no ${command}`);
  return one.path;
};

/** What the swap route answers: the Agent button and the Agent Panel as a page renders them. */
const swapAnswer = (rendered: Rendered) => ({
  ok: true,
  json: async () => ({ button: rendered.button, panel: rendered.panel }),
});

/** A textarea as the panel reads and writes one: its text, its caret, its height and its focus. */
const textarea = (value: string, caret: [number, number] = [0, 0]) => {
  const button = { disabled: false };
  const box = {
    value,
    readOnly: false,
    button,
    selectionStart: caret[0],
    selectionEnd: caret[1],
    caret,
    focused: false,
    style: {} as Record<string, string>,
    scrollHeight: 26,
    offsetHeight: 26,
    clientHeight: 26,
    parentElement: { querySelector: (selector: string): unknown => (selector === "[data-thread-send]" ? button : null) },
    closest: (_selector: string): unknown => null,
    focus: () => {
      box.focused = true;
    },
    setSelectionRange: (start: number, end: number) => {
      box.caret = [start, end];
    },
  };
  return box;
};

/** One turn, or one dot, as the page holds it: its dataset, and whether it is still there. */
interface Node {
  dataset: Record<string, string>;
  gone: boolean;
  remove: () => void;
  closest: (selector: string) => Node | null;
}

const node = (dataset: Record<string, string> = {}): Node => {
  const one: Node = {
    dataset,
    gone: false,
    remove: () => {
      one.gone = true;
    },
    closest: () => null,
  };
  return one;
};

/** One Agent Session's turn: the ✕ inside it finds it by the route its dataset names. */
const turnNode = (path: string): Node => {
  const turn = node({ agentSession: path });
  turn.closest = (selector) => (selector === "[data-agent-session]" ? turn : null);
  return turn;
};

/**
 * A page holding the server's Agent Panel: the panel element carries the dataset its markup names,
 * the turns it shows are the ones its markup carries, and a swap puts the next rendered panel in
 * the panel's place — so no attribute on this page is typed by the test.
 */
function fakePage(
  current: Shown,
  swapTo: Shown | Shown[],
  options: {
    text?: string;
    caret?: [number, number];
    focused?: boolean;
    folded?: boolean;
    /** The conversation's scroll, for the test of where a load lands. */
    body?: { scrollTop: number; scrollHeight: number; clientHeight: number; addEventListener: (type: string, handler: () => void) => void };
    /** The Activity folds the page holds open, and the keys the swapped-in panel's markup carries. */
    activity?: { open: string[]; fresh: string[] };
  } = {},
) {
  const old = textarea(options.text ?? "", options.caret);
  const fresh = textarea("", [0, 0]);
  const swapped: unknown[] = [];
  const parsed: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  let folded = options.folded ?? false;
  let index = 0;
  let page = current;
  let turns = current.runs.map(turnNode);
  let failing = current.failed.map(turnNode);
  let dots = Array.from({ length: current.dots }, () => node());

  /** One panel the page can hold: its dataset, its composer, and the swap that follows it. */
  const chain: Array<{ shown: Shown; node: Record<string, unknown> }> = [];
  /** Each panel's Activity folds, by the keys its markup carries: only the page's own are ever open. */
  const folds: Array<Array<{ open: boolean; dataset: Record<string, string> }>> = [];
  const build = (shown: Shown, input: ReturnType<typeof textarea>) => {
    const held = (folds.length === 0 ? (options.activity?.open ?? []) : (options.activity?.fresh ?? [])).map((key) => ({
      open: folds.length === 0,
      dataset: { activityKey: key },
    }));
    folds.push(held);
    const one: Record<string, unknown> = {
      dataset: shown.dataset,
      querySelector: (selector: string) =>
        selector === "[data-thread-input]" ? input : selector === ".thread-body" ? (options.body ?? null) : null,
      querySelectorAll: (selector: string) => (selector === "details[data-activity-key]" ? held : []),
      replaceWith: () => {},
    };
    one["replaceWith"] = (element: unknown) => {
      swapped.push(element);
      index += 1;
      const next = chain[index];
      if (!next) throw new Error(`the page has held ${chain.length} panels, so a swap has nowhere to go`);
      page = next.shown;
      turns = next.shown.runs.map(turnNode);
      failing = next.shown.failed.map(turnNode);
      dots = Array.from({ length: next.shown.dots }, () => node());
    };
    input.closest = (selector: string) => (selector === ".agent-panel" ? one : null);
    chain.push({ shown, node: one });
    return one;
  };

  /** The panel the page holds now: the one its last swap put there. */
  const panel = () => chain[index]!.node;
  const swaps = Array.isArray(swapTo) ? swapTo : [swapTo];
  build(current, old);
  for (const shown of swaps) build(shown, shown === swaps[0] ? fresh : textarea("", [0, 0]));

  const host = {
    hasAttribute: () => folded,
    toggleAttribute: (_name: string, value: boolean) => void (folded = value),
    querySelectorAll: () => [] as unknown[],
  };
  const agents = { innerHTML: "" };
  const alive = (nodes: Node[]) => nodes.filter((one) => !one.gone);

  globals["getComputedStyle"] = () => ({ lineHeight: "21px", fontSize: "14px" });
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    getElementById: (id: string) => (id === "item-page" ? host : id === "agent-panel" ? panel() : null),
    querySelector: (selector: string) => {
      if (selector === ".thread-run.running") return alive(turns)[0] ?? null;
      if (selector === ".thread-run.failed") return alive(failing)[0] ?? null;
      if (selector === ".item-agents") return agents;
      return null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === ".thread-run.running[data-agent-session]") return alive(turns);
      if (selector === '.thread-dot[aria-label="Agent Session failed"]') return alive(dots);
      return [];
    },
    createElement: () => ({
      set innerHTML(value: string) {
        parsed.push(value);
      },
      get firstElementChild() {
        return chain[index + 1]?.node ?? null;
      },
    }),
    get activeElement() {
      return options.focused ? old : null;
    },
  };

  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };

  return {
    listeners,
    parsed,
    swapped,
    agents,
    reloads,
    dots,
    turns: () => alive(turns),
    failing: () => alive(failing),
    folded: () => folded,
    fresh,
    activity: () => folds,
    /** The page the server streams in again: the turn it shows is the one it rendered. */
    rerender: () => {
      index = 0;
      page = current;
      turns = current.runs.map(turnNode);
      failing = current.failed.map(turnNode);
    },
    shown: () => page,
  };
}

/** What the routes answer, each in turn: the last answer stands for every call after it. */
const scripted = (asked: string[], answers: Record<string, unknown[]>) => {
  globals["fetch"] = async (path: string, init?: { method?: string }) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    const queue = answers[`${init?.method ?? "GET"} ${path}`] ?? [];
    return queue.length > 1 ? queue.shift() : (queue[0] ?? { ok: false });
  };
};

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
