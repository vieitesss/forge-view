// The Agent Panel's fake page, shared by the two client test files that drive it: the panel's own
// (client/agent-panel.test.ts) and its composer's (client/thread.test.ts). Every route, state and
// turn the page carries is read from the server's own markup — `createAgentPanel(...).parts(...)` —
// so an attribute renamed there fails a test instead of drifting.

import type { AgentEvent } from "../../agent/index.ts";
import { fakeRunner, removeScratch, yields, type Script } from "../../agent/fake-runner.ts";
import { fakeClock } from "../../fake-clock.ts";
import type { FullItem, ItemDetail, ListedPR } from "../../github/index.ts";
import { fakeRex } from "../../implement/fake-rex.ts";
import type { Implementation } from "../../implement/index.ts";
import type { Poller } from "../../poller/index.ts";
import { openStore, type Store } from "../../store/index.ts";
import { createAgentPanel, type AgentPanel } from "../agent-panel.ts";

const globals = globalThis as unknown as Record<string, unknown>;

/** Enough microtask turns for a poll's answer and the swap it causes to land. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Every store a test opened: one test can stage the same Item mid-run and again once it ended. */
const opened: Store[] = [];

/** Ends what a test staged: every store it opened, and the scratch its runs wrote. */
export function clearAgentPanel(): void {
  for (const one of opened.splice(0)) one.close();
  removeScratch();
}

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
export const fullItem = (repo: string, number: number, extra: Partial<ListedPR> & { bodyHTML?: string } = {}): FullItem => {
  const item = pr(repo, number, extra);
  return { ...item, bodyHTML: `<p>${item.body}</p>`, ...extra };
};

/** An Item's detail as the store keeps it: the Item every panel decision reads. */
export const detail = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail => ({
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

export const REPO = "acme/app";
export const NUMBER = 5;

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
export interface Rendered {
  button: string;
  panel: string;
  folded: boolean;
}

/** An Item whose page holds an Agent Panel, and the run the test's script drives it through. */
export interface Staged {
  store: Store;
  panel: AgentPanel;
  render: () => Rendered;
}

/** What the test decides about the Item whose page it stages: the Item, and its Implementation. */
export interface StagedPage {
  /** The Item the page is about: the owner's own conflicting PR unless the test stages its own. */
  item?: ItemDetail;
  /** Where this Item's Implementation opens, when the test stages one. */
  implementation?: Implementation;
}

/**
 * The Item and its Agent Panel as the server renders them: the store, the panel and the script the
 * run follows, so what a test puts on its page is the server's markup and never a copy of it.
 */
export function staged(script: Script, page: StagedPage = {}): Staged {
  const item = page.item ?? conflictedPr(REPO, NUMBER);
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  opened.push(store);
  const panel = createAgentPanel({
    store,
    poller: fakePoller(),
    agentRunner: fakeRunner(script),
    clock,
    implementation: () => page.implementation ?? null,
    rexRunner: fakeRex({}).runner,
  });
  const { repo, number } = item.item;
  store.track(repo);
  store.putItem(repo, number, item);
  const render = (): Rendered => {
    const held = store.getItem(repo, number)?.value;
    if (held === undefined) throw new Error(`the store holds no Item ${repo}#${number}`);
    const parts = panel.parts(held);
    return { button: String(parts.button), panel: String(parts.panel), folded: parts.folded };
  };
  return { store, panel, render };
}

/** A run the test holds open, so the same Item renders mid-run and again once it ended. */
export const heldRun = (end: AgentEvent = { type: "result", text: "rewrote the body" }) => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const script: Script = async function* () {
    await gate;
    yield end;
  };
  return { script, finish: () => release() };
};

/** A run that ends at once, so its turn is on the page before any poll starts. */
export const failedRun = (): Script => yields([{ type: "error", message: "the run refused to write" }]);

/** Sends one of the Item's commands from the route its own markup carries, as the composer does. */
export async function startCommand(item: Staged, command: string): Promise<void> {
  const route = routeOf(item.render().panel, command);
  const response = await post(item.panel, route);
  if (response.status !== 202) throw new Error(`${command} answered ${response.status}`);
  await flush();
}

/** Sends the owner's words on the Thread's own route, as the composer's Enter does. */
export async function startMessage(item: Staged, text: string): Promise<void> {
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
export interface Shown extends Rendered {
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
  /** The dataset of each slash command the composer carries, in the order the markup renders them. */
  commands: Array<Record<string, string>>;
}

/** Reads a rendered panel the way the client does: off its own markup. */
export async function shownOf(rendered: Rendered): Promise<Shown> {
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
  // The composer's commands are the Item's, as its own markup names them: words and routes both.
  const commands = (await elements(panel, "[data-thread-command]")).map(datasetOf);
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
    commands,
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
export const swapAnswer = (rendered: Rendered) => ({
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
export interface Node {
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
export function fakePage(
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
  const note = { textContent: "" };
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
        selector === "[data-thread-input]"
          ? input
          : selector === ".thread-note"
            ? note
            : selector === ".thread-body"
              ? (options.body ?? null)
              : null,
      querySelectorAll: (selector: string) =>
        selector === "details[data-activity-key]"
          ? held
          : selector === "[data-thread-command]"
            ? shown.commands.map((dataset) => ({ dataset }))
            : [],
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
    note,
    dots,
    turns: () => alive(turns),
    failing: () => alive(failing),
    folded: () => folded,
    old,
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
export const scripted = (asked: string[], answers: Record<string, unknown[]>) => {
  globals["fetch"] = async (path: string, init?: { method?: string }) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    const queue = answers[`${init?.method ?? "GET"} ${path}`] ?? [];
    return queue.length > 1 ? queue.shift() : (queue[0] ?? { ok: false });
  };
};
