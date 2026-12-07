// The Agent Panel's Item and PR builders and its request helpers, in one copy: the panel's own
// server tests (src/web/agent-panel.test.ts) and the fake page its two client tests drive
// (client/agent-panel.fixture.ts) build the same Items and send the same writes, so a new field on
// ListedPR or ItemDetail is added here once.

import type { FullItem, ItemDetail, ListedPR } from "../github/index.ts";
import type { Poller } from "../poller/index.ts";
import type { AgentPanel } from "./agent-panel.ts";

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
export const conflictedPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(repo, number, {
    item: fullItem(repo, number, { author: "owner" }),
    merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false },
    ...extra,
  });

/**
 * A poller that never reaches GitHub. The panel reads one Item, forced, before a write and when a
 * run ends; that is the only poller surface its routes use.
 */
export const fakePoller = (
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

export const get = (panel: AgentPanel, path: string) => answer(panel, new Request(`${HERE}${path}`), path);

/** A write from the app's own origin, unless the test names another in `headers`. */
export const post = (panel: AgentPanel, path: string, headers: Record<string, string> = {}) =>
  answer(panel, new Request(`${HERE}${path}`, { method: "POST", headers: { origin: HERE, ...headers } }), path);

export const del = (panel: AgentPanel, path: string, headers: Record<string, string> = {}) =>
  answer(panel, new Request(`${HERE}${path}`, { method: "DELETE", headers: { origin: HERE, ...headers } }), path);

/** Writes a body as the panel does, from the app's own origin unless the test says otherwise. */
export const postJson = (panel: AgentPanel, path: string, body: unknown, headers: Record<string, string> = {}) =>
  answer(
    panel,
    new Request(`${HERE}${path}`, {
      method: "POST",
      headers: { origin: HERE, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    path,
  );
