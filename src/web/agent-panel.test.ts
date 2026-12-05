// The Agent Panel module on its own: its parts are what the Item page renders, and its routes are
// every agent write. The tests drive `createAgentPanel` directly instead of going through the whole
// server, so a panel behaviour is proved by the panel rather than by a page's HTML.

import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ActivityAction, ActivityTool, AgentEvent, AgentQuestion, AgentRunner, Thread, ThreadState } from "../agent/index.ts";
import { fakeRunner, inFlight, removeScratch, settle, yields, type FakeRunner } from "../agent/fake-runner.ts";
import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { FullItem, Item, ItemDetail, ListedPR } from "../github/index.ts";
import { fakeRex, rexPayload } from "../implement/fake-rex.ts";
import type { Implementation, RexRunner } from "../implement/index.ts";
import type { Poller } from "../poller/index.ts";
import { openStore, type Store } from "../store/index.ts";
import { createAgentPanel, type AgentPanel } from "./agent-panel.ts";

let store: Store | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
  removeScratch();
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

/** An issue as a repository listing holds it: an Item with none of a PR's extra fields. */
const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  repo,
  number,
  kind: "issue",
  title: `Issue ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/issues/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  ...extra,
});

/** The same issue, as its own page carries it: plus GitHub's HTML for the body. */
const fullIssue = (repo: string, number: number, extra: Partial<Item> = {}): FullItem => ({
  ...issue(repo, number, extra),
  bodyHTML: `<p>Body of ${number}</p>`,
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

/**
 * A poller that never reaches GitHub. The panel reads one Item, forced, before a write and when a
 * run ends; that is the only poller surface its routes use.
 */
const fakePoller = (
  options: {
    onRefreshItem?: (repo: string, kind: string, number: number, force: boolean) => void;
    /** The Item read GitHub never answers: `refreshItem` answers `false`, as a failed read does. */
    itemRefreshFails?: boolean;
  } = {},
): Pick<Poller, "refreshItem"> => ({
  refreshItem: async (repo, kind, number, refresh) => {
    options.onRefreshItem?.(repo, kind, number, refresh?.force === true);
    return options.itemRefreshFails !== true;
  },
});

const panelApp = (
  options: {
    poller?: Pick<Poller, "refreshItem">;
    agentRunner?: AgentRunner;
    /** Where a repository's Implementation would open; null offers no verb, as a missing directory does. */
    implementation?: (repo: string) => Implementation | null;
    rexRunner?: RexRunner;
    /** A store to share with an earlier panel, as a restart does. */
    store?: Store;
  } = {},
) => {
  const clock = fakeClock();
  const shared = options.store ?? openStore(":memory:", clock);
  store = shared;
  const panel = createAgentPanel({
    store: shared,
    poller: options.poller ?? fakePoller(),
    agentRunner: options.agentRunner ?? fakeRunner(yields([])),
    clock,
    implementation: options.implementation ?? (() => null),
    rexRunner: options.rexRunner ?? fakeRex({}).runner,
  });
  return { store: shared, panel, clock };
};

/** The Agent button and the Agent Panel as an Item's page renders them, and how the page opens. */
const render = (panel: AgentPanel, s: Store, repo: string, number: number) => {
  const item = s.getItem(repo, number)?.value;
  if (item === undefined) throw new Error(`the store holds no Item ${repo}#${number}`);
  const shown = panel.parts(item);
  return { button: String(shown.button), panel: String(shown.panel), folded: shown.folded };
};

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

const get = (panel: AgentPanel, path: string) => answer(panel, new Request(`${HERE}${path}`), path);
const post = (panel: AgentPanel, path: string, headers: Record<string, string> = {}) =>
  answer(panel, new Request(`${HERE}${path}`, { method: "POST", headers: { origin: HERE, ...headers } }), path);
const del = (panel: AgentPanel, path: string, headers: Record<string, string> = {}) =>
  answer(panel, new Request(`${HERE}${path}`, { method: "DELETE", headers: { origin: HERE, ...headers } }), path);

/** Writes a body as the panel does, from the app's own origin unless the test says otherwise. */
const postJson = (panel: AgentPanel, path: string, body: unknown, headers: Record<string, string> = {}) =>
  answer(
    panel,
    new Request(`${HERE}${path}`, {
      method: "POST",
      headers: { origin: HERE, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    path,
  );

/** Every Agent Session turn's opening tag, in panel order, so a test can count runs and pick one by route. */
const runsOf = (panel: string): string[] =>
  [...panel.matchAll(/<li class="thread-turn thread-owner thread-run[^>]*>/g)].map((match) => match[0]);
const runOf = (panel: string, path: string): string => runsOf(panel).find((tag) => tag.includes(path)) ?? "";

/** The commands a panel's composer carries, as the hidden data under it names them. */
const carried = (panel: string): Array<{ command: string; path: string; opens?: string }> =>
  [...panel.matchAll(/<span data-thread-command="([^"]+)" data-thread-post="([^"]+)"(?: data-thread-opens="([^"]+)")?><\/span>/g)].map(
    (match) => ({ command: match[1] ?? "", path: match[2] ?? "", ...(match[3] === undefined ? {} : { opens: match[3] }) }),
  );
/* ---------- Update PR body: one Agent Session per PR, started from the page ---------- */

/** The PR the body write is about: the owner's own, open, from a branch called `widget`. */
const ownPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(repo, number, { item: fullItem(repo, number, { author: "owner" }), ...extra });

test("a POST on the owner's own open PR starts one Agent Session for that PR", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/busy#7");
  expect(agent.prompts[0]).toContain("`widget`");
  expect(agent.prompts[0]).toContain("https://github.com/acme/busy/pull/7");
});

test("the PR body route refuses a closed PR, someone else's PR, an issue, an untracked repository and a cross-origin POST", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { item: fullItem("acme/busy", 7, { state: "CLOSED" }) }));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8, { viewerDidAuthor: false }));
  s.putItem("acme/busy", 9, ownPr("acme/busy", 9, { item: fullIssue("acme/busy", 9) }));
  s.putItem("acme/busy", 10, ownPr("acme/busy", 10, { headRefName: null }));

  const closed = await post(panel, "/api/agent/pr-body/acme/busy/7");
  const notOwn = await post(panel, "/api/agent/pr-body/acme/busy/8");
  const anIssue = await post(panel, "/api/agent/pr-body/acme/busy/9");
  const noBranch = await post(panel, "/api/agent/pr-body/acme/busy/10");
  const untracked = await post(panel, "/api/agent/pr-body/other/thing/7");
  const foreign = await post(panel, "/api/agent/pr-body/acme/busy/7", { origin: "https://elsewhere.example" });

  expect([closed.status, notOwn.status, anIssue.status, noBranch.status, untracked.status]).toEqual([404, 404, 404, 404, 404]);
  expect(foreign.status).toBe(403);
  expect(agent.prompts).toHaveLength(0);
});

test("a PR closed since the last poll is refused, because the click reads it again first", async () => {
  const agent = fakeRunner(yields([]));
  let asked = "";
  const { store: s, panel } = panelApp({
    agentRunner: agent,
    poller: fakePoller({
      // GitHub answers the forced read with a PR that closed after the page was rendered.
      onRefreshItem: (repo, kind, number, force) => {
        asked = `${repo}:${kind}:${number}:force=${force}`;
        s.putItem(repo, number, ownPr(repo, number, { item: fullItem(repo, number, { state: "CLOSED" }) }));
      },
    }),
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(asked).toBe("acme/busy:pr:7:force=true");
  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a PR body run is refused when the click's read of the PR fails, so no cache is judged", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent, poller: fakePoller({ itemRefreshFails: true }) });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(503);
  expect(await res.text()).toContain("GitHub could not be read");
  expect(agent.prompts).toHaveLength(0);
});

test("a head branch no command may carry hides the button and is refused before any run", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { headRefName: "feat/`x`;y" }));

  const page = render(panel, s, "acme/busy", 7).panel;
  const res = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(page).not.toContain("data-agent-session");
  expect(res.status).toBe(422);
  expect(await res.text()).toContain("legal branch name");
  expect(agent.prompts).toHaveLength(0);
});

test("a pr-body PR whose base branch is odd answers as missing, because that kind never carries the base", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { item: fullItem("acme/busy", 7, { state: "CLOSED" }), baseRefName: "bad..base" }));

  const res = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a second click of the kind already running is refused, and starts no second one", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const first = await post(panel, "/api/agent/pr-body/acme/busy/7");
  const again = await post(panel, "/api/agent/pr-body/acme/busy/7");

  expect(await first.json()).toEqual({ status: "running" });
  expect(again.status).toBe(409);
  expect(await again.text()).toContain("a pr-body run is already running for this pull request");
  expect(agent.prompts).toHaveLength(1);
});

test("the status route reports the run until it ends, and nothing for a PR never run", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8));

  const never = await get(panel, "/api/agent/pr-body/acme/busy/8");
  await post(panel, "/api/agent/pr-body/acme/busy/7");
  const running = await get(panel, "/api/agent/pr-body/acme/busy/7");

  expect(never.status).toBe(404);
  expect(await running.json()).toEqual({ status: "running", activity: 0 });
});

test("the status route says how much Activity the run recorded, so the page can swap on it", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const agent = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield { type: "activity", entry: callTo("t-1", "Bash", "bun test") };
    yield { type: "activity", entry: callTo("t-2", "Read", "src/web/agent-panel.ts") };
    await gate;
    yield { type: "result", text: "Rewrote the body" };
  });
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const going = await (await get(panel, "/api/agent/pr-body/acme/busy/7")).json();
  finish();
  await settle();
  const ended = await (await get(panel, "/api/agent/pr-body/acme/busy/7")).json();

  expect(going).toEqual({ status: "running", activity: 2 });
  expect(ended).toEqual({ status: "done", activity: 2 });
});

test("a run of an untracked repository is neither served nor listed, and keeps no record", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  s.untrack("acme/busy");

  expect((await get(panel, "/api/agent/pr-body/acme/busy/7")).status).toBe(404);
  expect(s.agentSessions()).toEqual([]);
});

test("an untrack and re-track with nothing read between them still forgets the run", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }, { type: "result", text: "old-run-result" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();

  // The owner removes the repository and adds it back, with no read of the run in between.
  s.untrack("acme/busy");
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const status = await get(panel, "/api/agent/pr-body/acme/busy/7");
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(status.status).toBe(404);
  expect(page).not.toContain("old-run-result");
  expect(s.agentSessions()).toEqual([]);
});

test("a run in flight across an untrack and re-track does not save its result back", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const agent = fakeRunner(async function* () {
    await gate;
    yield { type: "result", text: "old-run-result" } satisfies AgentEvent;
  });
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(panel, "/api/agent/pr-body/acme/busy/7");

  s.untrack("acme/busy");
  s.track("acme/busy");
  finish();
  await settle();

  expect(s.agentSessions()).toEqual([]);
  expect((await get(panel, "/api/agent/pr-body/acme/busy/7")).status).toBe(404);
});

test("a finished run forces the Item's refresh, so the new body shows without waiting", async () => {
  const refreshed: string[] = [];
  const poller = fakePoller({
    onRefreshItem: (repo, kind, number, force) => refreshed.push(`${repo}:${kind}:${number}:force=${force}`),
  });
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]));
  const { store: s, panel } = panelApp({ poller, agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();

  // One forced read before the run is allowed to start, one after it wrote the body.
  expect(refreshed).toEqual(["acme/busy:pr:7:force=true", "acme/busy:pr:7:force=true"]);
  expect(await (await get(panel, "/api/agent/pr-body/acme/busy/7")).json()).toEqual({ status: "done", activity: 0 });
});

test("a finished run survives a restart: the next server reads it back from the store", async () => {
  const agent = fakeRunner(yields([
    { type: "session-id", id: "s-9" },
    { type: "result", text: "Rewrote the body" },
  ]));
  const first = panelApp({ agentRunner: agent });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(first.panel, "/api/agent/pr-body/acme/busy/7");
  await settle();

  const restarted = panelApp({ store: first.store });
  const page = render(restarted.panel, restarted.store, "acme/busy", 7).panel;

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body</span>`);
  expect(page).toContain("claude --resume s-9");
  expect(await (await get(restarted.panel, "/api/agent/pr-body/acme/busy/7")).json()).toEqual({ status: "done", activity: 0 });
});

test("each kind's gate decides the commands the composer carries, and Copilot's icon is not one", async () => {
  const { store, panel } = panelApp();
  store.track("acme/busy");
  // Own and open: the body run always qualifies; the conflict run needs a conflict.
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  store.putItem("acme/busy", 8, conflictedPr("acme/busy", 8));

  const pages = [7, 8].map((number) => render(panel, store, "acme/busy", number).panel);
  const plain = pages[0] as string;
  const conflicting = pages[1] as string;

  // One command per kind its gate allows, each carrying the route its POST goes to.
  expect(carried(plain)).toEqual([{ command: "/update-pr-body", path: "/api/agent/pr-body/acme/busy/7" }]);
  expect(plain).not.toContain("/api/agent/resolve-conflicts"); // nothing conflicts, so nothing offers it

  // A conflict adds the one other command: two, in the panel's order.
  expect(carried(conflicting)).toEqual([
    { command: "/update-pr-body", path: "/api/agent/pr-body/acme/busy/8" },
    { command: "/resolve-conflicts", path: "/api/agent/resolve-conflicts/acme/busy/8" },
  ]);
});

test("a PR no kind may start for carries no command at all", async () => {
  const { store, panel } = panelApp();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7, { viewerDidAuthor: false }));
  store.putItem("acme/busy", 8, ownPr("acme/busy", 8, { item: fullItem("acme/busy", 8, { state: "CLOSED" }) }));
  store.putItem("acme/busy", 9, ownPr("acme/busy", 9, { item: fullIssue("acme/busy", 9) }));

  const pages = [7, 8, 9].map((number) => render(panel, store, "acme/busy", number).panel);

  expect(pages.map((page) => carried(page))).toEqual([[], [], []]);
  expect(pages.map((page) => page.includes("data-agent-session"))).toEqual([false, false, false]);
});

test("the panel starts a run from the composer: no Agent menu, no chips and no confirm step", async () => {
  const { store, panel } = panelApp({ implementation: () => WORK });
  store.track("acme/busy");
  store.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));
  store.putItem("acme/busy", 8, openIssue("acme/busy", 8));

  const pages = [7, 8].map((number) => render(panel, store, "acme/busy", number).panel);

  for (const page of pages) {
    expect(page).not.toContain("agent-menu");
    expect(page).not.toContain("agent-chip");
    expect(page).not.toContain("agent-verb");
    expect(page).not.toContain("agent-confirm");
    expect(page).not.toContain("data-implement");
    expect(page).not.toContain("Rewrites this PR's body"); // no confirm step says what will happen
  }
});

test("a run still going shows as a running turn, and the panel's dot says so", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  const page = render(panel, s, "acme/busy", 7).panel;

  // The owner's command, then one line that says it is still going; nothing dismisses a live run.
  expect(page).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(page).toContain(`<span class="thread-run-status running" role="status">running…</span>`);
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run running");
  expect(page).not.toContain("data-agent-dismiss");
  // The live run carries the Stop that ends it, where the ✕ sits once it is done.
  expect(page).toContain(
    `<button type="button" class="thread-dismiss" data-agent-stop="/api/agent/pr-body/acme/busy/7/stop" title="Stop this run">Stop</button>`,
  );
  // A Thread with nothing said yet is not idle while one of its runs is: the dot says which is going.
  expect(page).toContain(`<span class="thread-dot running" role="img" aria-label="Agent Session running"`);
  // The other kind is still a command the panel carries.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body", "/resolve-conflicts"]);
});

test("a finished run shows its result line, the call auto mode refused, and the command that resumes it", async () => {
  const agent = fakeRunner(yields([
    { type: "session-id", id: "abc-123" },
    { type: "activity", entry: { kind: "tool", id: "b1", tool: "Bash", target: "git push origin main", edit: null, blocked: null, parent: null } },
    // A refused call marks its own Activity entry, where the owner sees the call it happened to.
    { type: "blocked", id: "b1", tool: "Bash", message: "auto mode blocked this" },
    { type: "result", text: "Rewrote the body: the why, then the change" },
  ]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body: the why, then the change</span>`);
  expect(page).toContain(`<li class="thread-act blocked"><div class="thread-act-call"><code>Bash</code>`);
  expect(page).toContain(`<span class="thread-act-blocked" title="auto mode blocked this">auto mode blocked this</span>`);
  expect(page).toContain(`<code>claude --resume abc-123</code>`);
  expect(page).toContain(`data-thread-copy="claude --resume abc-123"`);
  // One turn, done, with the ✕ that dismisses it: the command it answers to is its own bubble.
  expect(runsOf(page)).toHaveLength(1);
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run done");
  expect(page).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(page).toContain(`<button type="button" class="thread-dismiss" data-agent-dismiss`);
});

test("a run that failed says why, shows the refused call it made, and offers no approval", async () => {
  const agent = fakeRunner(yields([
    { type: "session-id", id: "abc-456" },
    { type: "activity", entry: { kind: "tool", id: "b1", tool: "Bash", target: "git push origin main", edit: null, blocked: null, parent: null } },
    { type: "blocked", id: "b1", tool: "Bash", message: "auto mode blocked this" },
    { type: "error", message: "the SDK stream ended" },
  ]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(page).toContain(`<span class="thread-run-status failed" role="status">the SDK stream ended</span>`);
  expect(page).toContain(`<li class="thread-act blocked">`);
  expect(page).toContain("claude --resume abc-456");
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run failed");
  // Nothing is going, so there is no Stop: only a run in flight has one to offer.
  expect(page).not.toContain("data-agent-stop");
  // Nothing is going and a run failed, so the dot says that rather than nothing.
  expect(page).toContain(`aria-label="Agent Session failed"`);
  expect(page).not.toContain("Approve");
});
/* ---------- Resolve conflicts: the same machinery, one kind over ---------- */

/** The PR a conflict run is about: the owner's own, open, `widget` conflicting with `main`. */
const conflictedPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  ownPr(repo, number, { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false }, ...extra });

const RESOLVE = "/api/agent/resolve-conflicts/acme/busy";

test("a POST on the owner's own conflicting PR starts one run that merges the base into its head", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(panel, `${RESOLVE}/7`);

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/busy#7");
  expect(agent.prompts[0]).toContain("head branch `widget`");
  expect(agent.prompts[0]).toContain("base branch `main`");
  expect(agent.prompts[0]).toContain("git merge origin/'main'");
  expect(agent.prompts[0]).toContain("git push origin HEAD:'widget'");
});

test("the resolve route refuses a forked PR, a PR whose head is its base, and a PR it may not touch, and starts nothing", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 8, conflictedPr("acme/busy", 8, { viewerDidAuthor: false }));
  s.putItem("acme/busy", 9, conflictedPr("acme/busy", 9, { item: fullItem("acme/busy", 9, { state: "CLOSED" }) }));
  // Open and the owner's, so only the merge state can refuse it.
  s.putItem("acme/busy", 10, ownPr("acme/busy", 10, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
  s.putItem("acme/busy", 11, conflictedPr("acme/busy", 11, { headRefName: "feat/`x`;y" }));
  s.putItem("acme/busy", 12, conflictedPr("acme/busy", 12, { baseRefName: "--force" }));
  // A fork's PR: `origin` is upstream, so a push of its head would land in the wrong repository.
  s.putItem("acme/busy", 13, conflictedPr("acme/busy", 13, { isCrossRepository: true }));
  // A fork PR whose head shares the base name would push `HEAD` onto the base branch itself.
  s.putItem("acme/busy", 14, conflictedPr("acme/busy", 14, { headRefName: "main", isCrossRepository: true }));

  const statuses = await Promise.all([8, 9, 10, 11, 12, 13, 14].map(async (number) => (await post(panel, `${RESOLVE}/${number}`)).status));
  const untracked = await post(panel, "/api/agent/resolve-conflicts/other/thing/7");
  const foreign = await post(panel, `${RESOLVE}/7`, { origin: "https://elsewhere.example" });

  expect(statuses).toEqual([404, 404, 404, 422, 422, 404, 404]);
  expect(untracked.status).toBe(404);
  expect(foreign.status).toBe(403);
  expect(agent.prompts).toHaveLength(0);
});

test("a conflict fixed since the last poll is refused, because the click reads the PR again first", async () => {
  const agent = fakeRunner(yields([]));
  let asked = "";
  const { store: s, panel } = panelApp({
    agentRunner: agent,
    poller: fakePoller({
      // GitHub answers the forced read with a PR that stopped conflicting since the page was drawn.
      onRefreshItem: (repo, kind, number, force) => {
        asked = `${repo}:${kind}:${number}:force=${force}`;
        s.putItem(repo, number, ownPr(repo, number, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
      },
    }),
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(panel, `${RESOLVE}/7`);

  expect(asked).toBe("acme/busy:pr:7:force=true");
  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a resolve-conflicts run is refused when the click's read of the PR fails, so no cache is judged", async () => {
  const agent = fakeRunner(yields([]));
  const { store: s, panel } = panelApp({ agentRunner: agent, poller: fakePoller({ itemRefreshFails: true }) });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(panel, `${RESOLVE}/7`);

  expect(res.status).toBe(503);
  expect(await res.text()).toContain("GitHub could not be read");
  expect(agent.prompts).toHaveLength(0);
  expect((await get(panel, `${RESOLVE}/7`)).status).toBe(404);
});

test("one Item runs both kinds at once, each with its own status", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  // Own, open and conflicting: both kinds qualify for this one PR.
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const body = await post(panel, "/api/agent/pr-body/acme/busy/7");
  const resolve = await post(panel, `${RESOLVE}/7`);
  const bodyStatus = await get(panel, "/api/agent/pr-body/acme/busy/7");
  const resolveStatus = await get(panel, `${RESOLVE}/7`);

  expect(await body.json()).toEqual({ status: "running" });
  expect(await resolve.json()).toEqual({ status: "running" });
  expect(await bodyStatus.json()).toEqual({ status: "running", activity: 0 });
  expect(await resolveStatus.json()).toEqual({ status: "running", activity: 0 });
  expect(agent.prompts).toHaveLength(2);
  expect(agent.prompts[0]).toContain("/visual-pr");
  expect(agent.prompts[1]).toContain("git merge");
});

test("a page shows each kind's own finished run: its result and its resume command", async () => {
  // Each kind's run answers in its own words, so the panel's two lines cannot be one run twice.
  const agent = fakeRunner(async function* (prompt) {
    const body = prompt.includes("/visual-pr");
    yield { type: "session-id", id: body ? "body-1" : "merge-1" } satisfies AgentEvent;
    yield { type: "result", text: body ? "Rewrote the body" : "Merged origin/main" } satisfies AgentEvent;
  });
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await post(panel, `${RESOLVE}/7`);
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body</span>`);
  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main</span>`);
  expect(page).toContain("claude --resume body-1");
  expect(page).toContain("claude --resume merge-1");
});

test("DELETE dismisses a finished run, 404s one that never ran, and 409s one still going", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8));

  const never = await del(panel, "/api/agent/pr-body/acme/busy/8");
  const otherKind = await del(panel, `${RESOLVE}/7`);
  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const foreign = await del(panel, "/api/agent/pr-body/acme/busy/7", { origin: "https://elsewhere.example" });
  const untracked = await del(panel, "/api/agent/pr-body/other/thing/7");
  const dismissed = await del(panel, "/api/agent/pr-body/acme/busy/7");
  const page = render(panel, s, "acme/busy", 7).panel;
  const status = await get(panel, "/api/agent/pr-body/acme/busy/7");

  expect([never.status, otherKind.status, untracked.status]).toEqual([404, 404, 404]);
  expect(foreign.status).toBe(403);
  expect(dismissed.status).toBe(204);
  expect(s.agentSessions()).toEqual([]);
  expect(page).not.toContain("Rewrote the body");
  expect(page).not.toContain("claude --resume s-1");
  expect(status.status).toBe(404);
});

test("DELETE refuses a run still going, and leaves it running", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, `${RESOLVE}/7`);
  const refused = await del(panel, `${RESOLVE}/7`);

  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("a resolve-conflicts run is still going for this pull request");
  expect(await (await get(panel, `${RESOLVE}/7`)).json()).toEqual({ status: "running", activity: 0 });
});

test("a finished run's turn outlives its command: a resolved PR keeps the record and offers no conflict run", async () => {
  const agent = fakeRunner(yields([{ type: "session-id", id: "abc-789" }, { type: "result", text: "Merged origin/main: resolved src/a.ts" }]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, `${RESOLVE}/7`);
  await settle();
  // GitHub now says the PR merges: the conflict is gone, so the kind is no longer eligible.
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
  const page = render(panel, s, "acme/busy", 7).panel;

  // The command is gone from the composer, and the run it started is still readable.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body"]);
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main: resolved src/a.ts</span>`);
  expect(page).toContain("claude --resume abc-789");
  expect(page).toContain("data-agent-dismiss");
});

test("a finished conflict run says what it did, that it made no call, and how to resume it", async () => {
  const agent = fakeRunner(yields([
    { type: "session-id", id: "abc-789" },
    { type: "result", text: "Merged origin/main: resolved src/a.ts" },
  ]));
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, `${RESOLVE}/7`);
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main: resolved src/a.ts</span>`);
  // A run that made no call has no fold to open, and nothing else to report.
  expect(page).not.toContain("thread-activity");
  expect(page).toContain("claude --resume abc-789");
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
  // Still conflicting, so the command is still offered: the run can be asked for again.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body", "/resolve-conflicts"]);
});

test("a conflict run still going shows as a running turn, and the panel's dot says so", async () => {
  const agent = fakeRunner(inFlight);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, `${RESOLVE}/7`);
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run running");
  expect(page).toContain(`<div class="thread-bubble">/resolve-conflicts</div>`);
  expect(page).toContain('aria-label="Agent Session running"');
  // The Thread itself is idle, and its session's run is the one going: the foot spins for it too.
  expect(page).toContain(`<div class="thread-working" role="status" aria-label="Agent working">`);
});

test("a run that resolved the conflict keeps its result once GitHub says the PR merges", async () => {
  let refreshed = 0;
  const poller = fakePoller({
    onRefreshItem: (repo, kind, number, _force) => {
      refreshed += 1;
      // The forced read before the run sees the conflict; the one after it sees the merge.
      if (refreshed > 1) s?.putItem(repo, number, ownPr(repo, number, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
    },
  });
  const agent = fakeRunner(yields([{ type: "session-id", id: "s-1" }, { type: "result", text: "Merged origin/main" }]));
  const { store: s, panel } = panelApp({ poller, agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(panel, `${RESOLVE}/7`);
  await settle();
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;

  expect(refreshed).toBeGreaterThan(1);
  expect(page).toContain("Merged origin/main");
  // The conflict is gone, so its command is too; the run's own turn stays readable.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body"]);
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
});

/* ---------- Implement: the owner's manager, opened in a Rex terminal ---------- */

/** Where the Implement tests would open: a session label and a directory the route need not check. */
const WORK: Implementation = { label: "work_home", directory: "/Users/owner/work/home" };

/** An open issue of a tracked repository, as its own page carries it. */
const openIssue = (repo: string, number: number, extra: Partial<Item> = {}): ItemDetail =>
  detail(repo, number, { item: fullIssue(repo, number, extra) });

/** A rex whose every session and window is already there, so one call opens the window. */
const rexWithNoWindow = () =>
  fakeRex({
    "session.list": { sessions: [{ session_id: "session:1", label: "work_home" }] },
    "session.view": { windows: [] },
    "session.new_window": { window_id: "window:1", block_ids: ["block:1"] },
  });

test("an open issue carries Implement, with the route and the directory the manager opens in", async () => {
  const { store: s, panel } = panelApp({ implementation: () => WORK });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const page = render(panel, s, "acme/app", 7).panel;

  // The command the owner types, the route its POST goes to, and where the panel knows it opens.
  expect(carried(page)).toEqual([{ command: "/implement", path: "/api/implement/acme/app/7", opens: "/Users/owner/work/home" }]);
  expect(page).toContain("<li><code>/implement</code></li>");
  expect(page).toContain("Ask anything, or type /implement.");
});

test("a POST opens the manager in Rex and answers the session it opened in", async () => {
  const rex = rexWithNoWindow();
  const { store: s, panel } = panelApp({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const res = await post(panel, "/api/implement/acme/app/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ label: "work_home" });
  expect(rexPayload(rex.calls.at(-1))).toEqual({
    session_id: "session:1",
    window_label: "acme/app#7",
    layout: {
      block: {
        flavor: "com.superlogical.terminal.shell",
        options: {
          cwd: "/Users/owner/work/home",
          command: [
            "claude",
            "--model",
            "claude-opus-5-5",
            "--effort",
            "medium",
            "/manager Implement https://github.com/acme/app/issues/7",
          ],
        },
      },
    },
  });
});

test("Implement offers nothing for a pull request, a closed issue, or an issue with no directory", async () => {
  const rex = rexWithNoWindow();
  const { store: s, panel } = panelApp({
    implementation: (repo) => (repo === "acme/app" ? WORK : null),
    rexRunner: rex.runner,
  });
  s.track("acme/app");
  s.track("acme/closed");
  s.putItem("acme/app", 7, ownPr("acme/app", 7));
  s.putItem("acme/app", 8, openIssue("acme/app", 8, { state: "CLOSED" }));
  s.putItem("acme/closed", 9, openIssue("acme/closed", 9));

  const page = render(panel, s, "acme/app", 7).panel;
  const closedPage = render(panel, s, "acme/app", 8).panel;
  const noDirectoryPage = render(panel, s, "acme/closed", 9).panel;
  const aPr = await post(panel, "/api/implement/acme/app/7");
  const closed = await post(panel, "/api/implement/acme/app/8");
  const noDirectory = await post(panel, "/api/implement/acme/closed/9");

  expect(page).not.toContain(`data-thread-command="/implement"`);
  expect(closedPage).not.toContain(`data-thread-command="/implement"`);
  expect(noDirectoryPage).not.toContain(`data-thread-command="/implement"`);
  expect([aPr.status, closed.status, noDirectory.status]).toEqual([404, 404, 404]);
  expect(rex.calls).toEqual([]);
});

test("the Implement route refuses an untracked repository, another origin and any method but POST", async () => {
  const rex = rexWithNoWindow();
  const { store: s, panel } = panelApp({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const untracked = await post(panel, "/api/implement/other/thing/7");
  const foreign = await post(panel, "/api/implement/acme/app/7", { origin: "https://elsewhere.example" });
  const read = await get(panel, "/api/implement/acme/app/7");

  expect([untracked.status, foreign.status, read.status]).toEqual([404, 403, 405]);
  expect(rex.calls).toEqual([]);
});

test("a rex that refuses the call says so, and the click opens nothing", async () => {
  const rex = fakeRex({});
  const { store: s, panel } = panelApp({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const res = await post(panel, "/api/implement/acme/app/7");

  expect(res.status).toBe(502);
  expect(await res.text()).toContain("unexpected call: api call session.list");
});

/* ---------- Threads: the owner asks one Item's questions, the agent answers ---------- */

/** The one question a Thread's run puts to the owner. */
const fruits: AgentQuestion[] = [
  {
    question: "Which fruit?",
    header: "Fruit",
    multiSelect: false,
    // One option the tool explains, so the panel has to show the explanation too.
    options: [{ label: "banana" }, { label: "cherry", description: "the sour one" }],
  },
];

/** A runner that answers with `text`, after the session it either starts or continues. */
const answeringAgent = (text: string): FakeRunner =>
  fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield { type: "result", text };
  });

/** A runner that asks, then answers with what came back: the question round trip through the route. */
const askingAgent = (): FakeRunner =>
  fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(fruits);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}.` };
  });

/** A runner that never ends, as one still answering does not. */
const busyAgent = (): FakeRunner =>
  fakeRunner(async function* () {
    await new Promise<void>(() => {});
  });

const threadOf = async (panel: AgentPanel): Promise<Thread> =>
  (await (await get(panel, "/api/thread/acme/app/5")).json()) as Thread;

/** Polls the Thread's route until it is in `state`, as the panel does; a turn is never slept on. */
const threadState = async (panel: AgentPanel, state: ThreadState): Promise<Thread> => {
  for (let i = 0; i < 100; i++) {
    const thread = await threadOf(panel);
    if (thread.state === state) return thread;
    await settle();
  }
  throw new Error(`the Thread never became ${state}: it is ${(await threadOf(panel)).state}`);
};

test("a GET on a tracked Item with no Thread answers an empty one", async () => {
  const { store: s, panel } = panelApp();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await get(panel, "/api/thread/acme/app/5");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    repo: "acme/app",
    number: 5,
    state: "idle",
    sessionId: null,
    messages: [],
    activity: [],
    handoff: null,
    question: null,
    error: null,
  });
});

test("a posted message starts a turn whose reply the Thread keeps, under the Item's prompt", async () => {
  const agent = answeringAgent("It adds a widget.");
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await postJson(panel, "/api/thread/acme/app/5/messages", { text: "What does it add?" });

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  const thread = await threadState(panel, "idle");
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds a widget."]);
  expect(thread.sessionId).toBe("sdk-thread");
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/app#5");
  expect(agent.prompts[0]).toContain("a pull request: Add the widget");
});

test("a message posted while the agent is answering answers 409, and the Thread says so", async () => {
  const { store: s, panel } = panelApp({ agentRunner: busyAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await postJson(panel, "/api/thread/acme/app/5/messages", { text: "First?" })).status).toBe(202);
  const second = await postJson(panel, "/api/thread/acme/app/5/messages", { text: "Second?" });

  expect(second.status).toBe(409);
  expect(await second.text()).toContain("the agent is answering");
  expect((await threadOf(panel)).state).toBe("running");
  expect((await threadOf(panel)).messages.map((message) => message.text)).toEqual(["First?"]);
});

test("the agent's question reaches the route, and the owner's answer carries the run on", async () => {
  const { store: s, panel } = panelApp({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await postJson(panel, "/api/thread/acme/app/5/messages", { text: "Which fruit?" })).status).toBe(202);
  const waiting = await threadState(panel, "waiting");
  expect(waiting.question).toEqual(fruits);
  expect(waiting.messages.map((message) => message.text)).toEqual(["Which fruit?"]);

  // While the question is open another message would queue behind it.
  const refused = await postJson(panel, "/api/thread/acme/app/5/messages", { text: "Another?" });
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("answer it");

  const answered = await postJson(panel, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "banana" } });
  expect(answered.status).toBe(202);
  const done = await threadState(panel, "idle");
  expect(done.question).toBeNull();
  expect(done.messages.map((message) => message.text)).toEqual(["Which fruit?", "You chose banana."]);

  // The question is answered once: nothing is open for a second answer.
  const again = await postJson(panel, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "cherry" } });
  expect(again.status).toBe(409);
});

test("a Thread route refuses an untracked repository, an unknown Item, a cross-origin write and a bad body", async () => {
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent("unused") });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await get(panel, "/api/thread/acme/other/5")).status).toBe(404);
  expect((await get(panel, "/api/thread/acme/app/not-a-number")).status).toBe(404);
  expect((await postJson(panel, "/api/thread/acme/app/9/messages", { text: "hi" })).status).toBe(404);
  expect((await get(panel, "/api/thread/acme/app/5/messages")).status).toBe(405);
  expect(
    (await postJson(panel, "/api/thread/acme/app/5/messages", { text: "hi" }, { origin: "http://evil.example" })).status,
  ).toBe(403);
  expect((await postJson(panel, "/api/thread/acme/app/5/messages", { text: "   " })).status).toBe(400);
  expect((await postJson(panel, "/api/thread/acme/app/5/messages", {})).status).toBe(400);
  expect((await postJson(panel, "/api/thread/acme/app/5/answer", { answers: "banana" })).status).toBe(400);
  expect((await postJson(panel, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "" } })).status).toBe(400);
  expect((await postJson(panel, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "   " } })).status).toBe(400);
  expect((await postJson(panel, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "banana" } })).status).toBe(409);
});

test("the Agent Panel route answers the button and the panel a load of the Item renders", async () => {
  const { store: s, panel } = panelApp();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await get(panel, "/api/agent-panel/acme/app/5");
  const swapped = (await res.json()) as { button: string; panel: string };

  expect(res.status).toBe(200);
  // The title line's copy of the Agent button, and the panel with its own copy in the head.
  expect(swapped.button).toContain(`class="thread-agent-button" data-thread-toggle`);
  expect(swapped.panel).toContain(`<aside class="agent-panel" id="agent-panel"`);
  // The panel carries the route it is read again from, so the browser never builds one.
  expect(swapped.panel).toContain(`data-thread-swap="/api/agent-panel/acme/app/5"`);
  // What the route sends is what a load renders, so a swap cannot drift from a reload.
  const rendered = render(panel, s, "acme/app", 5);
  expect(rendered.button).toContain(swapped.button);
  expect(rendered.panel).toContain(swapped.panel);
});

test("the Agent Panel route refuses an untracked repository and an Item the store does not hold", async () => {
  const { store: s, panel } = panelApp();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await get(panel, "/api/agent-panel/acme/other/5")).status).toBe(404);
  expect((await get(panel, "/api/agent-panel/acme/app/9")).status).toBe(404);
});

/* ---------- The Agent Panel: the Item's Thread, on the page ---------- */

/** A run whose call auto mode refused, and which then stopped: what a Thread reports after it. */
const refusedAgent = (): FakeRunner =>
  fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield {
      type: "activity",
      entry: { kind: "tool", id: "b1", tool: "Bash", target: "git push origin main", edit: null, blocked: null, parent: null },
    };
    yield { type: "blocked", id: "b1", tool: "Bash", message: "auto mode blocked this" };
    yield { type: "error", message: "the run stopped after a refused action" };
  });

/**
 * A runner that answers the Thread's first question, then writes the Handoff document it is given
 * as the owner's `/handoff` skill does, or nothing at all.
 */
const handoffAgent = (document: string | null): FakeRunner =>
  fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.resume === undefined) {
      yield { type: "result", text: "It adds one widget." };
      return;
    }
    if (document !== null) {
      yield {
        type: "activity",
        entry: {
          kind: "tool",
          id: "w-handoff",
          tool: "Write",
          target: document,
          edit: { path: document, hunks: [{ before: null, after: "# Handoff" }] },
          blocked: null,
          parent: null,
        },
      };
    }
    yield { type: "result", text: "I wrote the handoff." };
  });

/** A runner whose Handoff never ends, as one still writing the document does not. */
const busyHandoffAgent = (): FakeRunner =>
  fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.resume === undefined) {
      yield { type: "result", text: "It adds one widget." };
      return;
    }
    await new Promise<void>(() => {});
  });

/** Starts a Handoff the way the panel does, and answers what the route said. */
const handoffThread = async (panel: AgentPanel): Promise<number> =>
  (await postJson(panel, "/api/thread/acme/app/5/handoff", {})).status;

/** Starts a Thread's turn the way the composer does, and answers what the route said. */
const askThread = async (panel: AgentPanel, text: string): Promise<number> =>
  (await postJson(panel, "/api/thread/acme/app/5/messages", { text })).status;

test("an Item with no message shows its Thread folded, named, and the commands it offers", async () => {
  const { store: s, panel } = panelApp();
  s.track("acme/app");
  s.putItem("acme/app", 5, ownPr("acme/app", 5));

  const rendered = render(panel, s, "acme/app", 5);
  const page = rendered.panel;
  const empty = page.slice(page.indexOf(`class="thread-empty"`), page.indexOf(`class="thread-composer"`));

  // The page starts folded around a Thread with nothing in it, and says where its routes are.
  expect(rendered.folded).toBe(true);
  expect(page).toContain(`data-thread="acme/app#5"`);
  expect(page).toContain(`data-thread-poll="/api/thread/acme/app/5"`);
  expect(page).toContain(`data-thread-state="idle"`);
  expect(page).toContain(`data-thread-start="folded"`);
  // The prompt box takes the owner's own words, so no browser suggestion list covers it, as none
  // covers Search.
  expect(page).toContain(`<textarea class="thread-input" data-thread-input rows="1" autocomplete="off"`);
  // The button is rendered twice — the title line's copy and the panel's header — and no more.
  expect(`${rendered.button}${page}`.match(/data-thread-toggle/g)).toHaveLength(2);
  // An idle Thread wears no dot.
  expect(page).not.toContain(`class="thread-dot`);
  // The empty state: what the Thread is about, and the commands its Item offers.
  expect(empty).toContain("<p>Thread about acme/app#5.</p>");
  expect(empty).toContain("<p>Ask anything or use a command:</p>");
  expect(empty).toContain("<li><code>/update-pr-body</code></li>");
  expect(empty).not.toContain("/handoff"); // no message yet, so no session to hand over
});

test("an open Thread shows the owner's words tinted and the agent's reply as Markdown", async () => {
  const answer = "It adds **one** widget:\n\n- the `W` class\n- a test\n\n<script>alert(1)</script> [a link](javascript:alert(1))";
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent(answer) });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  const rendered = render(panel, s, "acme/app", 5);
  const page = rendered.panel;

  // A Thread with a message opens: folded it would hide the conversation the owner came for.
  expect(rendered.folded).toBe(false);
  expect(page).toContain(`data-thread-start="open"`);
  expect(page).toContain(`<li class="thread-turn thread-owner"><div class="thread-who">You <span class="muted">`);
  expect(page).toContain(`<div class="thread-bubble">What does it add?</div>`);
  expect(page).toContain(`<li class="thread-turn thread-agent"><div class="thread-who">Agent <span class="muted">`);
  // A turn's time is the server clock's, 24-hour, and the instant it came from is marked up as one.
  expect(page).toMatch(`<div class="thread-who">You <span class="muted"><time datetime="2026-12-01T00:00:00.000Z">`);
  expect(page).toMatch(`<div class="thread-who">Agent <span class="muted"><time datetime="2026-12-01T00:00:00.000Z">`);
  expect(page).toMatch(/<div class="thread-who">Agent <span class="muted"><time[^>]*>\d{2}:\d{2}<\/time><\/span><\/div>/);
  expect(page).toContain(`<div class="thread-bubble md"><p>It adds <strong>one</strong> widget:</p>`);
  expect(page).toContain("<ul><li>the <code>W</code> class</li><li>a test</li></ul>");
  // The run's own text is text: a tag it wrote and a `javascript:` link arrive as characters.
  expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt; [a link](javascript:alert(1))");
  expect(page).not.toContain("<script>alert");
  expect(page).not.toContain(`href="javascript:`);
  // With a message in it the Thread's note still names the commands the Item offers: its PR body,
  // the Handoff its session now makes possible, and the `/new` that drops what the Thread holds.
  expect(page).toContain("Ask anything, or type /update-pr-body, /handoff, /new.");
  // The run has a session, so the header carries the one command that resumes it while idle too.
  expect(headOf(page)).toContain(`data-thread-copy="claude --resume sdk-thread"`);
});

test("the conversation reads in time order: a message, then a run's turn, then the next message", async () => {
  const { store: s, panel, clock } = panelApp({ agentRunner: answeringAgent("It adds one widget.") });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  // The owner asks, then sends a command a minute later, then asks again after the run.
  expect((await postJson(panel, "/api/thread/acme/busy/7/messages", { text: "First question" })).status).toBe(202);
  await settle();
  clock.advance(60_000);
  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  clock.advance(60_000);
  expect((await postJson(panel, "/api/thread/acme/busy/7/messages", { text: "Second question" })).status).toBe(202);
  await settle();

  const page = render(panel, s, "acme/busy", 7).panel;
  const first = page.indexOf(`<div class="thread-bubble">First question</div>`);
  const run = page.indexOf(`data-agent-session="/api/agent/pr-body/acme/busy/7"`);
  const second = page.indexOf(`<div class="thread-bubble">Second question</div>`);

  // One list holds both kinds of turn, and each sits where its own moment puts it.
  expect(first).toBeGreaterThan(-1);
  expect(run).toBeGreaterThan(first);
  expect(second).toBeGreaterThan(run);
  // The session's own turn: the owner's command, then what the run did.
  const turn = page.slice(run, page.indexOf("</li>", run));
  expect(turn).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(turn).toContain(`<span class="thread-run-status done" role="status">It adds one widget.</span>`);
});

test("a waiting Thread asks its question on the page and answers it there", async () => {
  const { store: s, panel } = panelApp({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "Which fruit?")).toBe(202);
  await threadState(panel, "waiting");
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain(`data-thread-state="waiting"`);
  expect(page).toContain(`<span class="thread-dot waiting"`);
  expect(page).toContain(`<div class="thread-question"><p class="thread-ask-header">Fruit</p><p>Which fruit?</p>`);
  // One button per option, carrying the question it answers and the label it answers with.
  expect(page).toContain(
    `<button type="button" class="thread-option" data-thread-answer="Which fruit?" data-thread-label="banana"><span>banana</span></button>`,
  );
  // An option the tool explains carries the explanation under its label, in a line of its own.
  expect(page).toContain(
    `data-thread-label="cherry"><span>cherry</span><span class="thread-option-note">the sour one</span></button>`,
  );
  // The question owns the turn, so sending waits — the box still takes the owner's next words —
  // and the note says where the answer goes.
  expect(page).not.toContain(`data-thread-input rows="1" disabled`);
  expect(page).toContain("Answer the question above.");
  // Waiting on a question, the session it is in is still one the owner can resume.
  expect(headOf(page)).toContain(`data-thread-copy="claude --resume sdk-thread"`);
  // Waiting is still the turn's: the owner can stop it from here, on the Thread's own route.
  expect(page).toContain(`<button type="button" class="thread-copy" data-thread-stop="/api/thread/acme/app/5/stop" title="Stop this run">Stop</button>`);
});

test("a running Thread says so on the button, and its composer takes text but waits to send", async () => {
  const { store: s, panel } = panelApp({ agentRunner: busyAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain(`data-thread-state="running"`);
  expect(page).toContain(`<span class="thread-dot running"`);
  // The agent answering owns the turn, and only sending waits for it: the box takes the next question.
  expect(page).not.toContain(`data-thread-input rows="1" disabled`);
  expect(page).toContain("The agent is answering. Ask again when it is done.");
  // The agent answering owns the turn, and the owner can end it where they watch it.
  expect(page).toContain(`<button type="button" class="thread-copy" data-thread-stop="/api/thread/acme/app/5/stop" title="Stop this run">Stop</button>`);
});

test("a failed Thread reports its error, shows the refused call in its Activity, and keeps its session", async () => {
  const { store: s, panel } = panelApp({ agentRunner: refusedAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "Push it for me?")).toBe(202);
  await threadState(panel, "failed");
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain(`data-thread-state="failed"`);
  expect(page).toContain(`<span class="thread-dot failed"`);
  expect(page).toContain(`<p class="thread-error">the run stopped after a refused action</p>`);
  // A refused call is the run's own report, in its place in the Activity: never an approval.
  expect(page).toContain(`<li class="thread-act blocked"><div class="thread-act-call"><code>Bash</code>`);
  expect(page).toContain(`<span class="thread-act-blocked" title="auto mode blocked this">auto mode blocked this</span>`);
  // The session the run stopped in is the header's command, not the report's.
  expect(headOf(page)).toContain(`data-thread-copy="claude --resume sdk-thread"`);
  // A stopped run leaves the box open: the owner's next message continues the Thread.
  expect(page).not.toContain(`data-thread-input rows="1" disabled`);
  expect(page).toContain("The run stopped. Ask again, or resume the Agent Session in the terminal.");
});

test("a Handoff turn continues the Thread's session and shows the document and the command that resumes it", async () => {
  const document = join(tmpdir(), "handoff-forge-view.md");
  const agent = handoffAgent(document);
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  expect(await handoffThread(panel)).toBe(202);
  const thread = await threadState(panel, "idle");

  // The owner's own skill, on the session the Thread already had, and the document it left.
  expect(agent.prompts[1]?.startsWith("/handoff Continue the work on acme/app#5.")).toBe(true);
  expect(agent.resumes).toEqual([null, "sdk-thread"]);
  expect(thread.handoff).toEqual({ state: "done", path: document, error: null, at: EPOCH });
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds one widget."]);

  const page = render(panel, s, "acme/app", 5).panel;
  const turn = page.slice(
    page.indexOf("data-thread-handoff"),
    page.indexOf("</li></ol>", page.indexOf("data-thread-handoff")),
  );
  // The owner's command is their bubble, and under it one line: the document it wrote, copyable.
  expect(turn).toContain(`<div class="thread-bubble">/handoff</div>`);
  expect(turn).toContain(`<span class="thread-run-status done" role="status">Handoff written.</span>`);
  expect(turn).toContain(`<code>${document}</code>`);
  expect(turn).toContain(`data-thread-copy="${document}"`);
  // The session's command is the header's one job, so the turn itself carries none.
  expect(turn).not.toContain("claude --resume");
  // Nothing is running, so the composer offers no Stop.
  expect(page).not.toContain("data-thread-stop");
});

test("a Handoff still running says so, and a Handoff that wrote no document says that", async () => {
  const { store: s, panel } = panelApp({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));
  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  expect(await handoffThread(panel)).toBe(202);

  const running = render(panel, s, "acme/app", 5).panel;
  expect(running).toContain(`data-thread-handoff`);
  expect(running).toContain(`<span class="thread-run-status running" role="status">running…</span>`);
  // A Handoff still running has nothing to resume yet, so it offers no command to continue it.
  const runningTurn = running.slice(running.indexOf("data-thread-handoff"), running.indexOf("</li>", running.indexOf("data-thread-handoff")));
  expect(runningTurn).not.toContain("claude --resume");

  const { store: wroteNothing, panel: none } = panelApp({ agentRunner: handoffAgent(null) });
  wroteNothing.track("acme/app");
  wroteNothing.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(none, "What does it add?")).toBe(202);
  await threadState(none, "idle");
  expect(await handoffThread(none)).toBe(202);
  await threadState(none, "idle");

  const failed = render(none, wroteNothing, "acme/app", 5).panel;
  expect(failed).toContain(
    `<span class="thread-run-status failed" role="status">the run wrote no document</span>`,
  );
  // A failed Handoff is over: the session it ran in is resumed from the header, not from the turn.
  const failedTurn = failed.slice(failed.indexOf("data-thread-handoff"), failed.indexOf("</li>", failed.indexOf("data-thread-handoff")));
  expect(failedTurn).toContain(`<span class="thread-run-status failed" role="status">the run wrote no document</span>`);
  expect(failedTurn).not.toContain("claude --resume");
});

/** The panel's header row: the Agent button, and the Thread's one resume command at its right end. */
const headOf = (page: string): string => {
  const start = page.indexOf(`<div class="thread-head">`);
  return page.slice(start, page.indexOf("</div>", start));
};

test("a Thread with a session offers its resume command once, in the panel's header", async () => {
  // A Handoff that wrote its document, and one that wrote none: either way the session survives.
  const done = panelApp({ agentRunner: handoffAgent(join(tmpdir(), "handoff-forge-view.md")) });
  const failed = panelApp({ agentRunner: handoffAgent(null) });
  for (const { store: s, panel } of [done, failed]) {
    s.track("acme/app");
    s.putItem("acme/app", 5, detail("acme/app", 5));
    expect(await askThread(panel, "What does it add?")).toBe(202);
    await threadState(panel, "idle");
    expect(await handoffThread(panel)).toBe(202);
    await threadState(panel, "idle");
  }
  expect((await threadOf(failed.panel)).handoff?.state).toBe("failed");

  for (const { store: s, panel } of [done, failed]) {
    const page = render(panel, s, "acme/app", 5).panel;
    expect(headOf(page)).toContain(
      `<button type="button" class="thread-copy" data-thread-copy="claude --resume sdk-thread" title="claude --resume sdk-thread">Copy session</button>`,
    );
    // Once: no turn and no report repeats it, so the header is the only place it sits.
    expect(page.match(/data-thread-copy="claude --resume/g)).toHaveLength(1);
    expect(page).not.toContain(`<code>claude --resume`);
  }
});

test("a Thread with no session renders no resume command", async () => {
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent("It adds a widget.") });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const page = render(panel, s, "acme/app", 5).panel;
  expect(headOf(page)).not.toContain("data-thread-copy");
});

test("the Handoff route refuses a Thread with no session, and one that is running or waiting", async () => {
  const { store: s, panel } = panelApp({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  // Nothing to hand over before the Thread's first answer.
  const fresh = await postJson(panel, "/api/thread/acme/app/5/handoff", {});
  expect(fresh.status).toBe(409);
  expect(await fresh.text()).toContain("no session to hand over");

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  expect(await handoffThread(panel)).toBe(202);
  const again = await postJson(panel, "/api/thread/acme/app/5/handoff", {});
  expect(again.status).toBe(409);
  expect(await again.text()).toContain("the agent is answering");

  // The route's other refusals: another origin, an untracked repository, GET. An Item nobody asked
  // about has an empty Thread, so it has the same no session to hand over as any other.
  expect(
    (await postJson(panel, "/api/thread/acme/app/5/handoff", {}, { origin: "http://evil.example" })).status,
  ).toBe(403);
  expect((await postJson(panel, "/api/thread/acme/other/5/handoff", {})).status).toBe(404);
  expect((await postJson(panel, "/api/thread/acme/app/9/handoff", {})).status).toBe(409);
  expect((await get(panel, "/api/thread/acme/app/5/handoff")).status).toBe(405);
});

test("the Handoff route waits while the agent's question is open", async () => {
  const { store: s, panel } = panelApp({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));
  expect(await askThread(panel, "Which fruit?")).toBe(202);
  await threadState(panel, "waiting");

  const refused = await postJson(panel, "/api/thread/acme/app/5/handoff", {});
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("answer it before asking another");
});

test("/handoff is offered once the Thread has a session to hand over, and not before", async () => {
  const { store: s, panel } = panelApp({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  // No session yet: the panel carries the Item's own commands and names no Handoff.
  const fresh = render(panel, s, "acme/app", 5).panel;
  expect(carried(fresh).map((one) => one.command)).toEqual([]);

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  const offered = render(panel, s, "acme/app", 5).panel;
  expect(carried(offered)).toContainEqual({ command: "/handoff", path: "/api/thread/acme/app/5/handoff" });
  // The Thread has something to drop too, so `/new` is offered beside it.
  expect(offered).toContain("Ask anything, or type /handoff, /new.");

  // A Handoff already going is not offered again while it runs.
  expect(await handoffThread(panel)).toBe(202);
  const running = render(panel, s, "acme/app", 5).panel;
  expect(carried(running)).toEqual([]);
});

test("the command list is the Item's own, and an Item that offers none says so", async () => {
  const { store: s, panel } = panelApp({ implementation: () => WORK });
  s.track("acme/app");
  s.putItem("acme/app", 1, conflictedPr("acme/app", 1));
  s.putItem("acme/app", 2, openIssue("acme/app", 2));
  s.track("acme/other");
  s.putItem("acme/other", 3, detail("acme/other", 3, { viewerDidAuthor: false }));

  /** The commands one page lists, in the order it lists them. */
  const commandsOf = (page: string): string[] =>
    [...page.slice(page.indexOf(`class="thread-empty"`), page.indexOf(`class="thread-composer"`)).matchAll(/<li><code>(\/[\w-]+)<\/code><\/li>/g)].map(
      (match) => match[1] ?? "",
    );
  const conflicting = commandsOf(render(panel, s, "acme/app", 1).panel);
  const issue = commandsOf(render(panel, s, "acme/app", 2).panel);
  const foreign = render(panel, s, "acme/other", 3).panel;

  // The owner's PR: its body, and the conflicts it has.
  expect(conflicting).toEqual(["/update-pr-body", "/resolve-conflicts"]);
  // An open issue with a directory to open: Implement, and nothing a PR alone offers.
  expect(issue).toEqual(["/implement"]);
  // A PR that is neither the owner's nor conflicting offers no command, and says what is left.
  expect(commandsOf(foreign)).toEqual([]);
  expect(foreign).toContain("<p>Ask anything about this Item.</p>");
});

/* ---------- Stop and /new: the owner ends a run, and drops a Thread ---------- */

/** A Thread's run that does one thing and then never ends, as a turn still working does not. */
const workingAgent = (): FakeRunner =>
  fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield {
      type: "activity",
      entry: { kind: "tool", id: "b1", tool: "Bash", target: "bun test", edit: null, blocked: null, parent: null },
    };
    await new Promise<void>(() => {});
  });

/** Waits for the panel's Thread to show what its run has done so far. */
const threadActivity = async (panel: AgentPanel, entries: number): Promise<Thread> => {
  for (let i = 0; i < 100; i++) {
    const thread = await threadOf(panel);
    if (thread.activity.length >= entries) return thread;
    await settle();
  }
  throw new Error(`the Thread never recorded ${entries} Activity entries`);
};

/** An Agent Session's record as the store holds it, for what its own route cannot show. */
const recorded = (s: Store, key: string): { activity: unknown[] } =>
  (s.agentSession(key) ?? { activity: [] }) as { activity: unknown[] };

test("POST stop ends a running Thread at once, keeping its Activity, and 409s one with nothing running", async () => {
  const { store: s, panel } = panelApp({ agentRunner: workingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadActivity(panel, 1);
  const stopped = await post(panel, "/api/thread/acme/app/5/stop");

  expect(stopped.status).toBe(204);
  const thread = await threadOf(panel);
  expect(thread.state).toBe("failed");
  expect(thread.error).toBe("You stopped this run.");
  expect(thread.activity).toEqual([
    { kind: "tool", id: "b1", tool: "Bash", target: "bun test", edit: null, blocked: null, parent: null, at: EPOCH },
  ]);
  // Nothing is running any more, so a second stop has nothing to stop.
  expect((await post(panel, "/api/thread/acme/app/5/stop")).status).toBe(409);

  // The same guards as every other write of the panel's.
  expect((await post(panel, "/api/thread/acme/app/5/stop", { origin: "http://evil.example" })).status).toBe(403);
  expect((await post(panel, "/api/thread/acme/other/5/stop")).status).toBe(404);
  expect((await get(panel, "/api/thread/acme/app/5/stop")).status).toBe(405);
});

test("POST stop on an Agent Session ends that run, and 409s one with nothing running", async () => {
  const { store: s, panel } = panelApp({ agentRunner: workingAgent() });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  expect((await post(panel, "/api/agent/pr-body/acme/busy/7")).status).toBe(202);
  for (let i = 0; i < 100 && recorded(s, "acme/busy:7:pr-body").activity.length !== 1; i++) await settle();
  expect((await post(panel, "/api/agent/pr-body/acme/busy/7/stop")).status).toBe(204);

  const status = (await (await get(panel, "/api/agent/pr-body/acme/busy/7")).json()) as { status: string };
  expect(status.status).toBe("failed");
  expect(s.agentSession("acme/busy:7:pr-body")).toMatchObject({
    state: "failed",
    error: "You stopped this run.",
    activity: [
      { kind: "tool", id: "b1", tool: "Bash", target: "bun test", edit: null, blocked: null, parent: null, at: EPOCH },
    ],
  });
  // A run that is over is nothing to stop, and the route says so.
  expect((await post(panel, "/api/agent/pr-body/acme/busy/7/stop")).status).toBe(409);

  expect((await post(panel, "/api/agent/pr-body/acme/busy/7/stop", { origin: "http://evil.example" })).status).toBe(403);
  expect((await post(panel, "/api/agent/pr-body/acme/other/7/stop")).status).toBe(404);
  expect((await get(panel, "/api/agent/pr-body/acme/busy/7/stop")).status).toBe(405);
});

test("POST /new forgets the Thread and leaves the Item's Agent Sessions alone", async () => {
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent("It adds a widget.") });
  s.track("acme/app");
  s.putItem("acme/app", 5, ownPr("acme/app", 5));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  expect((await post(panel, "/api/agent/pr-body/acme/app/5")).status).toBe(202);

  expect((await post(panel, "/api/thread/acme/app/5/new")).status).toBe(204);
  // The Thread is gone, session and all, so the next message starts an empty one.
  expect(await threadOf(panel)).toMatchObject({ state: "idle", sessionId: null, messages: [], handoff: null });
  expect(s.agentSession("acme/app:5:pr-body")).not.toBeNull();
  // An Item with no Thread has nothing to drop, which is a reset all the same.
  expect((await post(panel, "/api/thread/acme/app/5/new")).status).toBe(204);

  expect((await post(panel, "/api/thread/acme/app/5/new", { origin: "http://evil.example" })).status).toBe(403);
  expect((await post(panel, "/api/thread/acme/other/5/new")).status).toBe(404);
  expect((await get(panel, "/api/thread/acme/app/5/new")).status).toBe(405);
});

test("POST /new is refused while the Thread runs or waits on a question", async () => {
  const busy = panelApp({ agentRunner: busyAgent() });
  busy.store.track("acme/app");
  busy.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(busy.panel, "What does it add?")).toBe(202);
  const running = await post(busy.panel, "/api/thread/acme/app/5/new");
  expect(running.status).toBe(409);
  expect(await running.text()).toContain("the agent is answering");
  expect((await threadOf(busy.panel)).state).toBe("running");

  const asking = panelApp({ agentRunner: askingAgent() });
  asking.store.track("acme/app");
  asking.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(asking.panel, "Which fruit?")).toBe(202);
  await threadState(asking.panel, "waiting");
  const waiting = await post(asking.panel, "/api/thread/acme/app/5/new");
  expect(waiting.status).toBe(409);
  expect(await waiting.text()).toContain("answer it");
  // Refused, not dropped: the Thread is still there to answer.
  expect((await threadOf(asking.panel)).question).toEqual(fruits);
});

test("/new is carried once the Thread has messages, and not while it runs or waits", async () => {
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent("It adds a widget.") });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  /** The commands a page carries, by their words. */
  const words = (page: string): string[] => carried(page).map((one) => one.command);

  // A Thread nobody has posted in has nothing to drop.
  expect(words(render(panel, s, "acme/app", 5).panel)).not.toContain("/new");

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  expect(carried(render(panel, s, "acme/app", 5).panel)).toContainEqual({
    command: "/new",
    path: "/api/thread/acme/app/5/new",
  });

  const busy = panelApp({ agentRunner: busyAgent() });
  busy.store.track("acme/app");
  busy.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(busy.panel, "What does it add?")).toBe(202);
  expect(words(render(busy.panel, busy.store, "acme/app", 5).panel)).not.toContain("/new");

  const asking = panelApp({ agentRunner: askingAgent() });
  asking.store.track("acme/app");
  asking.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(asking.panel, "Which fruit?")).toBe(202);
  await threadState(asking.panel, "waiting");
  expect(words(render(asking.panel, asking.store, "acme/app", 5).panel)).not.toContain("/new");
});

/* ---------- Activity: what each turn did, folded under it (docs/adr/0005) ---------- */

/** One tool call as the stream writes it, with nothing it did not do. */
const callTo = (id: string, tool: string, target: string | null, extra: Partial<ActivityTool> = {}): ActivityTool => ({
  kind: "tool",
  id,
  tool,
  target,
  edit: null,
  blocked: null,
  parent: null,
  ...extra,
});

/** A runner that does one scripted turn per run, in order: each turn its own calls, then its answer. */
const activityAgent = (turns: Array<{ entries: ActivityAction[]; text: string }>): FakeRunner => {
  let turn = 0;
  return fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    const scripted = turns[turn++] ?? { entries: [], text: "Nothing to do." };
    for (const entry of scripted.entries) yield { type: "activity", entry };
    yield { type: "result", text: scripted.text };
  });
};

test("each turn's Activity shows open under the owner's message, before the reply", async () => {
  const { store: s, panel, clock } = panelApp({
    agentRunner: activityAgent([
      { entries: [callTo("a1", "Bash", "bun test")], text: "First answer." },
      { entries: [callTo("b1", "Read", "src/a.ts"), callTo("b2", "Grep", "widget")], text: "Second answer." },
      { entries: [callTo("h1", "Write", "/tmp/handoff.md")], text: "I wrote it." },
    ]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  expect(await askThread(panel, "First?")).toBe(202);
  await threadState(panel, "idle");
  clock.advance(60_000);
  expect(await askThread(panel, "Second?")).toBe(202);
  await threadState(panel, "idle");
  clock.advance(60_000);
  expect(await handoffThread(panel)).toBe(202);
  await threadState(panel, "idle");

  const page = render(panel, s, "acme/app", 5).panel;
  const key = (at: number): string => `data-activity-key="thread:${at}"`;
  const first = page.indexOf(key(EPOCH));
  const second = page.indexOf(key(EPOCH + 60_000));
  const handoff = page.indexOf(key(EPOCH + 120_000));

  // An owner message opens a turn, so its Activity sits right under that bubble, and the reply
  // comes after it.
  expect(first).toBeGreaterThan(page.indexOf(`<div class="thread-bubble">First?</div>`));
  expect(first).toBeLessThan(page.indexOf("First answer."));
  expect(second).toBeGreaterThan(page.indexOf(`<div class="thread-bubble">Second?</div>`));
  expect(second).toBeLessThan(page.indexOf("Second answer."));
  expect(second).toBeGreaterThan(first);
  // The Handoff has no reply, so its Activity stays under its own line.
  expect(handoff).toBeGreaterThan(page.indexOf("data-thread-handoff"));
  expect(handoff).toBeGreaterThan(second);

  // Open, with no summary: the calls are the block, and nothing counts them.
  expect(page).not.toContain("<summary>");
  expect(page).not.toContain("tool call");

  // Each block holds only its own turn's calls.
  const one = page.slice(first, second);
  const two = page.slice(second, handoff);
  const three = page.slice(handoff);
  expect(one).toContain("<code>Bash</code>");
  expect(one).not.toContain("<code>Read</code>");
  expect(two).toContain("<code>Grep</code>");
  expect(two).not.toContain("<code>Bash</code>");
  expect(three).toContain("<code>Write</code>");
});

test("a subagent's calls and text nest under the call that started them, and an orphan stays on top", async () => {
  const { store: s, panel } = panelApp({
    agentRunner: activityAgent([
      {
        entries: [
          callTo("c1", "Task", "explore the repo"),
          { kind: "text", text: "Looking **inside**.", parent: "c1" },
          callTo("c2", "Grep", "widget", { parent: "c1" }),
          callTo("c3", "Read", "src/orphan.ts", { parent: "gone" }),
        ],
        text: "Done.",
      },
    ]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What is in there?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  // The subagent's text and call sit in a list of their own, inside the call that started them.
  expect(page).toContain(
    `<li class="thread-act"><div class="thread-act-call"><code>Task</code><span class="thread-act-target" title="explore the repo">explore the repo</span></div><ul class="thread-activity-list"><li class="thread-act"><div class="md muted"><p>Looking <strong>inside</strong>.</p></div></li><li class="thread-act"><div class="thread-act-call"><code>Grep</code>`,
  );
  // A parent the turn does not hold leaves the entry where it happened: at the top level.
  expect(page).toContain(
    `</ul></li><li class="thread-act"><div class="thread-act-call"><code>Read</code><span class="thread-act-target" title="src/orphan.ts">src/orphan.ts</span></div></li>`,
  );
});

test("an auto-mode refusal marks the call it refused, in place, with its reason", async () => {
  const { store: s, panel } = panelApp({
    agentRunner: activityAgent([
      {
        entries: [
          callTo("d1", "Read", "src/a.ts"),
          callTo("d2", "Bash", "rm -rf .", { blocked: "auto mode blocked this" }),
          callTo("d3", "Grep", "widget"),
        ],
        text: "Half of it.",
      },
    ]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "Delete it?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  // The refused call is the same line, marked, with what auto mode said about it.
  expect(page).toContain(
    `<li class="thread-act blocked"><div class="thread-act-call"><code>Bash</code><span class="thread-act-target" title="rm -rf .">rm -rf .</span><span class="thread-act-blocked" title="auto mode blocked this">auto mode blocked this</span></div></li>`,
  );
  const refused = page.indexOf("thread-act blocked");
  expect(refused).toBeGreaterThan(page.indexOf("<code>Read</code>"));
  expect(page.indexOf("<code>Grep</code>")).toBeGreaterThan(refused);
});

test("an edit's Activity holds a folded diff of each hunk: before as deletions, after as additions", async () => {
  const edit = {
    path: "src/a.ts",
    hunks: [
      { before: "const a = 1;", after: "const a = 2;" },
      { before: null, after: "export {}" },
    ],
  };
  const { store: s, panel } = panelApp({
    agentRunner: activityAgent([{ entries: [callTo("e1", "Edit", "src/a.ts", { edit })], text: "Changed it." }]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "Bump it?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain(
    `<details class="thread-act-edit" data-activity-key="thread:${EPOCH}:e1"><summary>Diff</summary><div class="diff diff-stacked"><div class="dl del"><span class="ln">1</span><span class="ln"></span><span class="tx">-const a = 1;</span></div><div class="dl add"><span class="ln"></span><span class="ln">1</span><span class="tx">+const a = 2;</span></div><div class="dl add"><span class="ln"></span><span class="ln">2</span><span class="tx">+export {}</span></div></div></details>`,
  );
});

test("a hostile target and text are escaped wherever Activity shows them", async () => {
  const { store: s, panel } = panelApp({
    agentRunner: activityAgent([
      {
        entries: [callTo("x1", "Bash", `<img src=x onerror="alert(1)">`), { kind: "text", text: "# <script>alert(1)</script>", parent: null }],
        text: "Read it.",
      },
    ]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What is in it?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain(
    `<span class="thread-act-target" title="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</span>`,
  );
  expect(page).not.toContain(`<img src=x onerror="alert(1)">`);
  expect(page).not.toContain("<script>alert(1)</script>");
  expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("a turn that did nothing renders no Activity", async () => {
  const { store: s, panel } = panelApp({ agentRunner: answeringAgent("It adds one widget.") });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What does it add?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  expect(page).toContain("It adds one widget.");
  expect(page).not.toContain("thread-activity");
});

test("a turn still running shows its open Activity under the owner's bubble", async () => {
  const agent = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield { type: "activity", entry: callTo("r1", "Bash", "bun test") };
    await new Promise<void>(() => {});
  });
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "Run the tests?")).toBe(202);
  await threadActivity(panel, 1);
  const page = render(panel, s, "acme/app", 5).panel;
  const key = page.indexOf(`data-activity-key="thread:${EPOCH}"`);

  // There is no answer yet, so the Activity sits under the owner's own bubble, open, with the
  // call it already made. What says it is still going is the spinner at the foot, not a summary.
  expect(key).toBeGreaterThan(page.indexOf(`<div class="thread-bubble">Run the tests?</div>`));
  expect(page.slice(key, page.indexOf("thread-composer", key))).toContain("<code>Bash</code>");
  expect(page).not.toContain("<summary>");
  expect(page).not.toContain("running</summary>");
});

test("an Agent Session's Activity shows open under its own run line", async () => {
  const agent = fakeRunner(
    yields([
      { type: "session-id", id: "sdk-pr" },
      { type: "activity", entry: callTo("p1", "Read", "src/web/thread.ts") },
      { type: "activity", entry: { kind: "text", text: "Rewrote the body.", parent: null } },
      { type: "result", text: "Rewrote the body." },
    ]),
  );
  const { store: s, panel } = panelApp({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(panel, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const page = render(panel, s, "acme/busy", 7).panel;
  const start = page.indexOf(`data-agent-session="/api/agent/pr-body/acme/busy/7"`);
  const key = page.indexOf(`data-activity-key="pr-body:${EPOCH}"`, start);
  const block = page.slice(key, page.indexOf("</li>", key));

  // The session's Activity sits under its own run's line, inside its turn, and it is open.
  expect(key).toBeGreaterThan(page.indexOf("thread-run-status", start));
  expect(block).not.toContain("<summary>");
  expect(block).toContain("<code>Read</code>");
  // Its run line already says the result, so the text block that repeats it is not shown again.
  expect(block).not.toContain("Rewrote the body.");
  expect(page.split("Rewrote the body.").length - 1).toBe(1);
});

test("a reply is shown once: the Activity drops the text block the reply repeats", async () => {
  const { store: s, panel } = panelApp({
    agentRunner: activityAgent([
      {
        entries: [callTo("a1", "Read", "src/a.ts"), { kind: "text", text: "It reads a widget.", parent: null }],
        text: "It reads a widget.",
      },
    ]),
  });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(panel, "What does it read?")).toBe(202);
  await threadState(panel, "idle");
  const page = render(panel, s, "acme/app", 5).panel;

  // The run's result repeats its last text block, so the Activity would say the reply twice.
  expect(page.split("It reads a widget.").length - 1).toBe(1);
  expect(page).toContain(`<div class="thread-bubble md"><p>It reads a widget.</p></div>`);
  expect(page).toContain("<code>Read</code>");
});

test("a spinner marks the conversation's foot while a run is going, and only then", async () => {
  const busy = panelApp({ agentRunner: busyAgent() });
  busy.store.track("acme/app");
  busy.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(busy.panel, "What does it add?")).toBe(202);
  const going = render(busy.panel, busy.store, "acme/app", 5).panel;

  // One spinner at the foot of the conversation, between the last turn and the composer's border.
  expect(going).toContain(`<div class="thread-working" role="status" aria-label="Agent working">`);
  expect(going.indexOf("thread-working")).toBeGreaterThan(going.indexOf("</ol>"));
  expect(going.indexOf("thread-working")).toBeLessThan(going.indexOf("thread-composer"));

  const waiting = panelApp({ agentRunner: askingAgent() });
  waiting.store.track("acme/app");
  waiting.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(waiting.panel, "Which fruit?")).toBe(202);
  await threadState(waiting.panel, "waiting");
  expect(render(waiting.panel, waiting.store, "acme/app", 5).panel).not.toContain("thread-working");

  const failed = panelApp({ agentRunner: refusedAgent() });
  failed.store.track("acme/app");
  failed.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(failed.panel, "Push it for me?")).toBe(202);
  await threadState(failed.panel, "failed");
  expect(render(failed.panel, failed.store, "acme/app", 5).panel).not.toContain("thread-working");

  const idle = panelApp({ agentRunner: answeringAgent("It adds one widget.") });
  idle.store.track("acme/app");
  idle.store.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(idle.panel, "What does it add?")).toBe(202);
  await threadState(idle.panel, "idle");
  expect(render(idle.panel, idle.store, "acme/app", 5).panel).not.toContain("thread-working");
});
