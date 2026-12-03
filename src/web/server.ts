// The web server's request handler: routes, the streamed Home page, and the hover-card data.
// It reads the store and asks the poller to refresh; it never calls GitHub itself. A plain
// `(Request) => Response` so tests drive it without opening a port.

import { systemClock, type Clock } from "../clock.ts";
import {
  buildPrBodyPrompt,
  buildResolveConflictsPrompt,
  createAgentSessions,
  createThreads,
  isLegalBranchName,
  type AgentAnswers,
  type AgentRunner,
  type AgentSessionKind,
} from "../agent/index.ts";
import { RateLimited, type BranchUpdateResult, type CopilotRequestResult, type ItemDetail } from "../github/index.ts";
import { openImplementation, type Implementation, type RexRunner } from "../implement/index.ts";
import { sendFeedback } from "../review/server.ts";
import type { Poller } from "../poller/index.ts";
import { parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { HOME_TITLE, emptyMessage, homeContent, repoSection, skeletonSection } from "./home.ts";
import { graphData } from "./graph.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { agentPanelParts, canResolveConflicts, canUpdatePrBody, itemPage, itemSkeleton, untrackedItem } from "./item.ts";
import { page, pageEnd, repoShort, sectionChunk } from "./layout.ts";
import { repoPage, repoSkeleton, untrackedRepo } from "./repo.ts";
import { sameOrigin } from "./same-origin.ts";
import { search, type SearchIndex, type SearchItem } from "./search.ts";

export interface AppDeps {
  store: Store;
  poller: Pick<Poller, "refreshRepo" | "refreshItem" | "status" | "backOff">;
  /** Built client bundles by file name, served under `/assets/`. */
  assets: Map<string, string>;
  /** Review mode: the feedback overlay script and its send route exist only when true. */
  review: boolean;
  /** The owner's GitHub login, for the sidebar; null when it could not be read. */
  login: string | null;
  /** Reads "ago" text against the same time the store stamps rows with. */
  clock?: Clock;
  /** Waits between reads while a queued branch update lands; injected so tests never wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Asks Copilot for a review; the one write, injected so tests never reach GitHub. */
  copilotReview: (repo: string, number: number) => Promise<CopilotRequestResult>;
  /** Merges a PR's base branch into it; the second write, injected so tests never reach GitHub. */
  updateBranch: (repo: string, number: number) => Promise<BranchUpdateResult>;
  /** Runs the Agent Sessions' prompts through the SDK; injected so tests never reach it. */
  agentRunner: AgentRunner;
  /** Where a repository's Implementation would open, or null when it has nowhere to open. */
  implementation: (repo: string) => Implementation | null;
  /** Runs the rex CLI; injected so tests never reach the owner's Rex sessions. */
  rexRunner: RexRunner;
}

const HTML = { "content-type": "text/html; charset=utf-8" };
const FONT_DIR = `${import.meta.dir}/fonts`;
const ICON_DIR = `${import.meta.dir}/static`;
/** The app icon at the paths the head links, by content type: the favicon, the SVG and the touch icon. */
const ICONS = new Map([
  ["favicon.ico", "image/x-icon"],
  ["icon.svg", "image/svg+xml"],
  ["apple-touch-icon.png", "image/png"],
]);

/**
 * How long the Update branch route waits for GitHub to land the merge the write only queued, and
 * how often it reads the Item while it waits: a few reads, ten seconds at the outside.
 */
const BRANCH_UPDATE_SETTLE_MS = 9 * 1000;
const BRANCH_UPDATE_READ_EVERY_MS = 2500;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A request body as JSON, or null when it is not JSON: the caller refuses that in its own words. */
const jsonOf = async (request: Request): Promise<unknown> => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

/** The text of a `{text}` body, or null when the body is not one. */
const textOf = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null) return null;
  const text = (body as { text?: unknown }).text;
  return typeof text === "string" && text.trim() !== "" ? text.trim() : null;
};

/** The owner's answers, keyed by question text, or null when the body holds no answer at all. */
const answersOf = (body: unknown): AgentAnswers | null => {
  if (typeof body !== "object" || body === null) return null;
  const answers = (body as { answers?: unknown }).answers;
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return null;
  const entries = Object.entries(answers).filter(
    (entry): entry is [string, string] =>
      entry[0] !== "" && typeof entry[1] === "string" && entry[1].trim() !== "",
  );
  return entries.length > 0 && entries.length === Object.keys(answers).length ? Object.fromEntries(entries) : null;
};

/** A whole page as a Response: the one place SafeHtml becomes a string. */
const htmlResponse = (body: SafeHtml, status = 200): Response => new Response(String(body), { status, headers: HTML });

type SendSection = (name: string, payload: unknown) => void;

/**
 * A page that paints at once: the shell and its skeletons go out immediately, then each
 * section as the poller's read finishes. A client that goes away leaves a closed stream, and
 * whatever the page was still rendering writes into it as a no-op: the page's work never
 * decides whether the process lives.
 */
function streamedPage(shell: SafeHtml, end: SafeHtml, run: (send: SendSection) => Promise<void>): Response {
  const encoder = new TextEncoder();
  /** Whether the page may still write: false once it ended or the client cancelled. */
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string): void => {
        if (open) controller.enqueue(encoder.encode(chunk));
      };
      const send: SendSection = (name, payload) => write(String(sectionChunk(name, payload)));
      write(String(shell));
      try {
        await run(send);
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : String(error) });
      }
      if (!open) return;
      write(String(end));
      open = false;
      controller.close();
    },
    cancel() {
      open = false;
    },
  });
  return new Response(stream, { headers: HTML });
}

/**
 * The prompt each kind of run gets, or null when the Item does not qualify: the kind's own gate,
 * asked again here on the detail GitHub just answered with. Each kind shares its gate with the
 * Item page, so a button and its route cannot disagree about whether a run may start.
 */
const AGENT_PROMPTS: Record<AgentSessionKind, (detail: ItemDetail) => string | null> = {
  "pr-body": (detail) =>
    canUpdatePrBody(detail)
      ? buildPrBodyPrompt({ repo: detail.item.repo, number: detail.item.number, headBranch: detail.headRefName, url: detail.item.url })
      : null,
  "resolve-conflicts": (detail) =>
    canResolveConflicts(detail)
      ? buildResolveConflictsPrompt({
          repo: detail.item.repo,
          number: detail.item.number,
          headBranch: detail.headRefName,
          baseBranch: detail.baseRefName,
          url: detail.item.url,
        })
      : null,
};

/** Whether a path segment names an Agent Session kind, without trusting a prototype's keys. */
const isAgentKind = (value: string): value is AgentSessionKind => Object.hasOwn(AGENT_PROMPTS, value);

/** The branches each kind's run carries: only these decide whether a name is legal for it. */
const AGENT_BRANCHES: Record<AgentSessionKind, (detail: ItemDetail) => (string | null)[]> = {
  "pr-body": (detail) => [detail.headRefName],
  "resolve-conflicts": (detail) => [detail.headRefName, detail.baseRefName],
};

/** Why a Thread refuses a message, by the state it is in: both mean one turn at a time. */
const THREAD_BUSY: Record<"running" | "waiting", string> = {
  running: "the agent is answering: wait for it to finish before asking again",
  waiting: "the agent asked a question: answer it before asking another",
};

/** Why a Thread refuses a Handoff it has nothing to continue. */
const NO_SESSION = "this Thread has no session to hand over: ask it something first";

export function createHandler(deps: AppDeps): (request: Request) => Promise<Response> {
  const {
    store,
    poller,
    assets,
    review,
    login,
    clock = systemClock,
    sleep = defaultSleep,
    copilotReview,
    updateBranch,
    agentRunner,
    implementation,
    rexRunner,
  } = deps;

  // The latest run of each kind per Item, kept in the store. A run that ends makes the Item stale
  // — the agent just wrote the PR body or pushed the PR's head branch — so the poller reads it
  // again and the page shows what changed without waiting.
  const sessions = createAgentSessions({
    runner: agentRunner,
    clock,
    store,
    onFinish: (session) => {
      void poller.refreshItem(session.repo, "pr", session.number, { force: true });
    },
  });

  // One Thread per Item, kept in the store too: it reads the Item and never writes to GitHub, so
  // a turn that ends leaves nothing for the poller to refresh.
  const threads = createThreads({ runner: agentRunner, clock, store });

  // One id per running server: a tab that sees it change knows the server restarted and reloads.
  const bootId = crypto.randomUUID();

  const shell = (title: string, active: string, content: Child): SafeHtml =>
    page({ title, repos: store.trackedRepositories(), login, active, content });

  const errorOf = (repo: string): string | null => poller.status().repos.find((status) => status.repo === repo)?.lastError ?? null;

  /** Cache first: each repository renders from the store; the ones never fetched stream in. */
  function home(): Response {
    const tracked = store.trackedRepositories();
    const now = clock();
    const pending: string[] = [];
    let visible = 0;
    const sections = tracked.map((repo) => {
      const cached = store.getRepo(repo);
      if (!cached) {
        pending.push(repo);
        return skeletonSection(repo);
      }
      const section = repoSection(repo, cached, errorOf(repo), now);
      if (section) visible++;
      return section;
    });
    const empty = pending.length || visible ? "" : emptyMessage(tracked.length);
    return streamedPage(shell(HOME_TITLE, "home", homeContent(sections, empty)), pageEnd(review), async (send) => {
      await Promise.all(
        pending.map(async (repo) => {
          await poller.refreshRepo(repo);
          const section = repoSection(repo, store.getRepo(repo), errorOf(repo), clock());
          if (section) visible++;
          send("repo", { repo, html: section ?? "" });
        }),
      );
      if (pending.length && !visible) send("empty", { html: emptyMessage(tracked.length) });
    });
  }

  /**
   * An Item page: the cached detail at once, then, if the poller has a fresher copy (or the
   * Item was never fetched), the page again in its place. A repository outside the Allowlist
   * is never fetched.
   */
  async function item(owner: string, name: string, rawNumber: string): Promise<Response> {
    const display = `${owner}/${name}`;
    const ref = parseItemRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });
    const { repo, number } = ref;
    const title = `${repoShort(display)}#${number}`;
    if (!store.trackedRepositories().includes(repo)) {
      return htmlResponse(html`${shell(title, "", untrackedItem(display, number, `${display}#${number}`))}${pageEnd(review)}`);
    }

    /** An Item's page: its structure and its bodies, in one piece. */
    const render = (detail: ItemDetail): SafeHtml =>
      itemPage(
        detail,
        graphData(store, detail.item),
        login,
        threads.get(detail.item.repo, detail.item.number),
        sessions.list(detail.item.repo, detail.item.number),
        implementation(detail.item.repo),
      );
    const cached = store.getItem(repo, number);
    const content = cached
      ? render(cached.value)
      : itemSkeleton(`${display}#${number}`, store.itemSummary(repo, number));
    return streamedPage(shell(title, repo, content), pageEnd(review), async (send) => {
      const known = cached?.value.item.kind ?? store.itemSummary(repo, number)?.kind;
      // The kind is unknown for an Item never listed: try a PR, then an issue.
      for (const kind of known ? [known] : (["pr", "issue"] as const)) {
        await poller.refreshItem(repo, kind, number);
        if (store.getItem(repo, number)) break;
      }
      const fresh = store.getItem(repo, number);
      if (!fresh) {
        send("error", { message: errorOf(repo) ?? "GitHub returned nothing for this Item" });
      } else if (fresh.fetchedAt.getTime() !== cached?.fetchedAt.getTime()) {
        send("item", { html: String(render(fresh.value)) });
      }
    });
  }

  /**
   * A Repo page: the cached listing at once; a repository never fetched shows skeletons and
   * then streams its lists in, like Home. A repository outside the Allowlist is never fetched.
   */
  function repo(owner: string, name: string): Response {
    const display = `${owner}/${name}`;
    const id = parseRepo(display)?.id;
    if (id === undefined) return new Response("not found", { status: 404 });
    if (!store.trackedRepositories().includes(id)) return htmlResponse(html`${shell(display, "", untrackedRepo(display))}${pageEnd(review)}`);

    const cached = store.getRepo(id);
    if (cached) return htmlResponse(html`${shell(display, id, repoPage(id, cached, errorOf(id), clock()))}${pageEnd(review)}`);
    return streamedPage(shell(display, id, repoSkeleton(id)), pageEnd(review), async (send) => {
      await poller.refreshRepo(id);
      send("repo", { repo: id, html: repoPage(id, store.getRepo(id), errorOf(id), clock()) });
    });
  }

  /** The hover card's data, from the cached listing or the cached Item: never a GitHub call. */
  function hoverItem(owner: string, name: string, rawNumber: string): Response {
    const ref = parseItemRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });
    const item = store.itemSummary(ref.repo, ref.number);
    if (!item) return new Response("not found", { status: 404 });
    const { repo: itemRepo, number: itemNumber, kind, title, state, isDraft, author, body } = item;
    return Response.json({ repo: itemRepo, number: itemNumber, kind, title, state, isDraft, author, body });
  }

  /**
   * The Search picker's index: every Tracked Repository, plus the Items of the ones the store
   * has a listing for. A repository never fetched contributes only its name.
   */
  function searchIndex(): SearchIndex {
    const repos = store.trackedRepositories();
    const items: SearchItem[] = [];
    for (const repo of repos) {
      const cached = store.getRepo(repo);
      if (!cached) continue;
      const { openPRs, closedPRsLast30Days, openIssues, closedLast30Days } = cached.value;
      const lists = [...openPRs, ...closedPRsLast30Days, ...openIssues, ...closedLast30Days];
      for (const { repo: itemRepo, number, kind, title, state, isDraft, updatedAt } of lists) {
        items.push({ repo: itemRepo, number, kind, title, state, isDraft, updatedAt });
      }
    }
    return { repos, items };
  }

  /**
   * One write route's `<owner>/<name>/<n>` as the store's keys: null when it names no Item, so
   * every handler refuses a bad path the same way before it asks GitHub anything.
   */
  function parseItemRef(owner: string, name: string, rawNumber: string): { repo: string; number: number } | null {
    const repo = parseRepo(`${owner}/${name}`)?.id;
    const number = /^[1-9]\d*$/.test(rawNumber) ? Number(rawNumber) : NaN;
    return repo === undefined || !Number.isSafeInteger(number) ? null : { repo, number };
  }

  /**
   * POST /api/copilot-review/<owner>/<name>/<n>: the one write in the app. A repository
   * outside the Allowlist is refused before anything is asked of GitHub, and a request that
   * went through refreshes what the click changed, so the pending state survives a reload.
   */
  async function requestCopilot(owner: string, name: string, rawNumber: string, request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    // Every request to this server is same-origin: another page's POST spends the owner's credits.
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const result = await copilotReview(ref.repo, ref.number);
    if (result.status !== "error") {
      // The Item's detail and its repository's listing both now say pending: refresh each, the
      // Item even though it was read a moment ago, because the click is what made it stale.
      void poller.refreshItem(ref.repo, "pr", ref.number, { force: true });
      void poller.refreshRepo(ref.repo);
    }
    return Response.json(result, { status: result.status === "error" ? 502 : 200 });
  }

  /**
   * Waits for an update GitHub only queued: the read right after the write still sees the old
   * head, so it reads the Item again until the PR is no longer behind its base, or the wait runs
   * out. Answers whether a read saw the update land.
   */
  async function settleBranchUpdate(repo: string, number: number): Promise<boolean> {
    const deadline = clock() + BRANCH_UPDATE_SETTLE_MS;
    for (;;) {
      await poller.refreshItem(repo, "pr", number, { force: true });
      // Not behind is what puts the button away: the page shows it for BEHIND and nothing else.
      if (store.getItem(repo, number)?.value.merge?.status !== "BEHIND") return true;
      if (clock() + BRANCH_UPDATE_READ_EVERY_MS >= deadline) return false;
      await sleep(BRANCH_UPDATE_READ_EVERY_MS);
    }
  }

  /**
   * POST /api/update-branch/<owner>/<name>/<n>: the app's second write, one click and no
   * question. Same guards as Copilot's — this origin, a Tracked Repository, an open PR — and a
   * click that went through waits for the queued merge to land, because the write made it stale.
   */
  async function requestBranchUpdate(owner: string, name: string, rawNumber: string, request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const item = store.itemSummary(ref.repo, ref.number);
    if (item?.kind !== "pr" || item.state !== "OPEN") return new Response("not found", { status: 404 });

    let result: BranchUpdateResult;
    try {
      result = await updateBranch(ref.repo, ref.number);
    } catch (error) {
      // A rate limit, or a `gh` that never reached GitHub: the client shows the words inline.
      if (error instanceof RateLimited) poller.backOff(error);
      result = { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (result.status === "updated") {
      // GitHub merges in the background, so the page must not reload onto the head it just left:
      // a wait that runs out answers `queued`, and the client says so instead of showing the button.
      const landed = await settleBranchUpdate(ref.repo, ref.number);
      if (!landed) return Response.json({ status: "queued" });
    }
    return Response.json(result, { status: { updated: 200, conflict: 409, forbidden: 403, error: 502 }[result.status] });
  }

  /**
   * POST /api/agent/<kind>/<owner>/<name>/<n>: one Agent Session's button. Same guards as the
   * other writes — this origin, a Tracked Repository — plus the kind's own gate on the PR GitHub
   * just described. The run takes minutes, so the answer is the session it started; GET on the
   * same path says where that session stands, and DELETE dismisses a finished one.
   */
  async function requestAgent(
    kind: AgentSessionKind,
    owner: string,
    name: string,
    rawNumber: string,
    request: Request,
  ): Promise<Response> {
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    // The page's copy can be a poll old, and the write is the one moment it matters: read the
    // Item again, then judge the Item GitHub just described. A read that failed leaves only the
    // cached copy, which is no basis for a write, so this click is refused.
    const fresh = await poller.refreshItem(ref.repo, "pr", ref.number, { force: true });
    if (!fresh) return new Response("GitHub could not be read for this pull request", { status: 503 });
    const detail = store.getItem(ref.repo, ref.number)?.value;
    if (detail === undefined) return new Response("not found", { status: 404 });
    // One run of a kind at a time: the same kind's second click is refused with the run it holds.
    // Another kind is free to run beside it, on the same Item.
    const current = sessions.get(ref.repo, ref.number, kind);
    if (current?.state === "running") {
      return new Response(`a ${kind} run is already running for this pull request`, { status: 409 });
    }
    // A branch no command may carry is its own refusal, so the click does not read as a missing PR.
    const legal = AGENT_BRANCHES[kind](detail).every((branch) => branch === null || isLegalBranchName(branch));
    const prompt = AGENT_PROMPTS[kind](detail);
    if (prompt === null) {
      return legal
        ? new Response("not found", { status: 404 })
        : new Response("the PR's head or base branch is not a legal branch name", { status: 422 });
    }

    const session = sessions.start({ repo: detail.item.repo, number: ref.number, kind, prompt });
    return Response.json({ status: session.state }, { status: 202 });
  }

  /** GET /api/agent/<kind>/…: where the Item's session of that kind stands; 404 when none was started. */
  function agentStatus(kind: AgentSessionKind, owner: string, name: string, rawNumber: string): Response {
    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref) return new Response("not found", { status: 404 });
    const session = sessions.get(ref.repo, ref.number, kind);
    return session ? Response.json({ status: session.state }) : new Response("not found", { status: 404 });
  }

  /**
   * DELETE /api/agent/<kind>/…: the owner dismisses a finished run, so its result leaves the page
   * and the disk. The same origin check as the POST guards it; a run still going is refused.
   */
  function dismissAgent(
    kind: AgentSessionKind,
    owner: string,
    name: string,
    rawNumber: string,
    request: Request,
  ): Response {
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const result = sessions.dismiss(ref.repo, ref.number, kind);
    if (result === "dismissed") return new Response(null, { status: 204 });
    if (result === "running") return new Response(`a ${kind} run is still going for this pull request`, { status: 409 });
    return new Response("not found", { status: 404 });
  }

  /**
   * The ref a Thread route acts on: an `owner/name` and a number in a Tracked Repository, or null
   * for the 404. A repository outside the Allowlist has no Thread, so no record is read for one.
   */
  function threadRef(owner: string, name: string, rawNumber: string): { repo: string; number: number } | null {
    const ref = parseItemRef(owner, name, rawNumber);
    return ref !== null && store.trackedRepositories().includes(ref.repo) ? ref : null;
  }

  /** GET /api/thread/<owner>/<name>/<n>: the Item's Thread, empty for an Item nobody asked about. */
  function threadStatus(owner: string, name: string, rawNumber: string): Response {
    const ref = threadRef(owner, name, rawNumber);
    return ref === null ? new Response("not found", { status: 404 }) : Response.json(threads.get(ref.repo, ref.number));
  }

  /**
   * GET /api/agent-panel/<owner>/<name>/<n>: the Agent button and the Agent Panel as the Item page
   * renders them, so the browser updates them in place instead of reloading the page.
   */
  function panelSwap(owner: string, name: string, rawNumber: string): Response {
    const ref = threadRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });
    const detail = store.getItem(ref.repo, ref.number)?.value;
    if (!detail) return new Response("not found", { status: 404 });
    const { button, panel } = agentPanelParts(
      detail,
      threads.get(ref.repo, ref.number),
      sessions.list(ref.repo, ref.number),
      implementation(ref.repo),
    );
    return Response.json({ button: String(button), panel: String(panel) });
  }

  /**
   * POST /api/thread/<owner>/<name>/<n>/messages: the owner's next question. The turn takes a while,
   * so the answer says it started; GET on the Thread says where it stands. A turn already going,
   * or a question of the agent's own still open, answers 409 instead of queueing a second turn.
   */
  async function postThreadMessage(
    owner: string,
    name: string,
    rawNumber: string,
    request: Request,
  ): Promise<Response> {
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = threadRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });

    const text = textOf(await jsonOf(request));
    if (text === null) return new Response("a message needs the owner's text", { status: 400 });

    // The first turn's prompt names the Item, so the Item has to be known before the run starts.
    const item = store.itemSummary(ref.repo, ref.number);
    if (item === null) return new Response("not found", { status: 404 });

    const result = threads.post({ repo: item.repo, number: item.number, kind: item.kind, title: item.title, text });
    if (result === "posted") return Response.json({ status: "running" }, { status: 202 });
    return new Response(THREAD_BUSY[result], { status: 409 });
  }

  /**
   * POST /api/thread/<owner>/<name>/<n>/answer: the owner answers the question the run is waiting
   * on, and that run carries on with what they chose. With no question open, 409.
   */
  async function answerThreadQuestion(
    owner: string,
    name: string,
    rawNumber: string,
    request: Request,
  ): Promise<Response> {
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = threadRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });

    const answers = answersOf(await jsonOf(request));
    if (answers === null) {
      return new Response("an answer is one choice per question, keyed by the question's text", { status: 400 });
    }

    if (threads.answer(ref.repo, ref.number, answers) === "answered") {
      return Response.json({ status: "running" }, { status: 202 });
    }
    return new Response("no question is open: this Thread has nothing to answer", { status: 409 });
  }

  /**
   * POST /api/thread/<owner>/<name>/<n>/handoff: the Thread's own session continues to write a
   * Handoff with the owner's `/handoff` skill. It is a turn, so a Thread already running or
   * waiting takes none, and one with no session has nothing to hand over.
   */
  function startThreadHandoff(owner: string, name: string, rawNumber: string, request: Request): Response {
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = threadRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });

    const result = threads.handoff(ref.repo, ref.number);
    if (result === "started") return Response.json({ status: "running" }, { status: 202 });
    return new Response(result === "no-session" ? NO_SESSION : THREAD_BUSY[result], { status: 409 });
  }

  /**
   * POST /api/implement/<owner>/<name>/<n>: the owner's manager, opened in a Rex terminal. Same
   * guards as the other writes — this origin, a Tracked Repository, an open issue — plus a
   * directory to open it in, which must exist. Nothing is recorded: the terminal is the record.
   */
  async function requestImplementation(
    owner: string,
    name: string,
    rawNumber: string,
    request: Request,
  ): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const item = store.itemSummary(ref.repo, ref.number);
    if (item?.kind !== "issue" || item.state !== "OPEN") return new Response("not found", { status: 404 });
    const place = implementation(item.repo);
    if (place === null) return new Response("nowhere to implement this issue", { status: 404 });

    try {
      await openImplementation(place, { repo: item.repo, number: item.number, url: item.url }, rexRunner);
      return Response.json({ label: place.label });
    } catch (error) {
      // A rex that is not running, or a session it refused: the client shows its words inline.
      return new Response(error instanceof Error ? error.message : String(error), { status: 502 });
    }
  }

  async function font(file: string): Promise<Response> {
    if (!/^[A-Za-z0-9._-]+\.(woff2|txt)$/.test(file)) return new Response("no such font", { status: 404 });
    const path = Bun.file(`${FONT_DIR}/${file}`);
    if (!(await path.exists())) return new Response("no such font", { status: 404 });
    const type = file.endsWith(".woff2") ? "font/woff2" : "text/plain; charset=utf-8";
    return new Response(path, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } });
  }

  async function icon(file: string): Promise<Response> {
    const type = ICONS.get(file);
    if (!type) return new Response("not found", { status: 404 });
    const path = Bun.file(`${ICON_DIR}/${file}`);
    if (!(await path.exists())) return new Response("not found", { status: 404 });
    return new Response(path, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } });
  }

  return async (request) => {
    const { pathname } = new URL(request.url);
    const readOnly = request.method === "GET" || request.method === "HEAD";
    /** Page, API and asset routes are read-only: any other method is refused with the ones allowed. */
    const get = (route: () => Response | Promise<Response>): Response | Promise<Response> =>
      readOnly ? route() : new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });

    try {
      let parts: string[];
      try {
        parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
      } catch {
        return new Response("not found", { status: 404 }); // malformed percent-encoding names no route
      }
      const [head, a, b, c] = parts;
      if (pathname === "/") return get(home);
      if (head === "api" && a === "boot" && parts.length === 2) return get(() => Response.json({ bootId }));
      if (head === "repo" && a && b && parts.length === 3) return get(() => repo(a, b));
      if (head === "item" && a && b && c && parts.length === 4) return get(() => item(a, b, c));
      if (head === "api" && a === "item" && b && c && parts.length === 5 && parts[4]) return get(() => hoverItem(b, c, parts[4]!));
      if (head === "api" && a === "search" && parts.length === 2) {
        const query = new URL(request.url).searchParams.get("q") ?? "";
        return get(() => Response.json(search(searchIndex(), query)));
      }
      if (head === "api" && a === "copilot-review" && b && c && parts[4] && parts.length === 5) {
        return await requestCopilot(b, c, parts[4], request);
      }
      if (head === "api" && a === "update-branch" && b && c && parts[4] && parts.length === 5) {
        return await requestBranchUpdate(b, c, parts[4], request);
      }
      if (head === "api" && a === "implement" && b && c && parts[4] && parts.length === 5) {
        return await requestImplementation(b, c, parts[4], request);
      }
      if (head === "api" && a === "thread" && b && c && parts[4] && parts.length === 5) {
        return get(() => threadStatus(b, c, parts[4]!));
      }
      if (head === "api" && a === "agent-panel" && b && c && parts[4] && parts.length === 5) {
        return get(() => panelSwap(b, c, parts[4]!));
      }
      if (head === "api" && a === "thread" && b && c && parts[4] && parts.length === 6) {
        // The three writes of one Thread: a message, the answer to the question it is waiting on,
        // and the Handoff that continues its own session.
        if (request.method !== "POST") {
          return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
        }
        if (parts[5] === "messages") return await postThreadMessage(b, c, parts[4]!, request);
        if (parts[5] === "answer") return await answerThreadQuestion(b, c, parts[4]!, request);
        if (parts[5] === "handoff") return startThreadHandoff(b, c, parts[4]!, request);
        return new Response("not found", { status: 404 });
      }
      if (head === "api" && a === "agent" && b && isAgentKind(b) && c && parts[4] && parts[5] && parts.length === 6) {
        // POST starts the run, a read says where it stands, DELETE dismisses a finished one. Any
        // other method, or a bad number, answers before the registry is touched.
        if (request.method === "POST") return await requestAgent(b, c, parts[4], parts[5], request);
        if (request.method === "DELETE") return dismissAgent(b, c, parts[4], parts[5], request);
        return readOnly ? agentStatus(b, c, parts[4], parts[5]) : new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD, POST, DELETE" } });
      }
      if (review && pathname === "/api/feedback/send") {
        if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
        if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });
        return await sendFeedback(request, clock);
      }
      if (head === "assets" && a && parts.length === 2) {
        return get(() => {
          const code = assets.get(a);
          if (!code) return new Response("no such asset", { status: 404 });
          // The bundle only changes with a restart: the browser revalidates each page load and
          // a 304 keeps its cached (and already compiled) copy.
          const etag = `"${Bun.hash(code).toString(36)}"`;
          const headers = { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", etag };
          if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          return new Response(code, { headers });
        });
      }
      if (head === "fonts" && a && parts.length === 2) return await get(() => font(a));
      if (parts.length === 1 && head && ICONS.has(head)) return await get(() => icon(head));
      return new Response("not found", { status: 404 });
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : String(error);
      const body = html`<h1>Forge View hit an error</h1><pre class="muted">${message}</pre><p><a href="/">back home</a></p>`;
      return htmlResponse(html`${shell("Error", "", body)}${pageEnd(review)}`, 500);
    }
  };
}
