// The Agent Panel module: the Agent button, the Agent Panel, and every route that reads or writes
// one. The Item page and the panel's own swap route both ask it for the pair, so a load and a swap
// cannot drift, and no other module carries agent code. The Panel updates in place, never by a
// reload: docs/adr/0004-agent-panel-updates-in-place.md.

import {
  buildPrBodyPrompt,
  buildResolveConflictsPrompt,
  createAgentSessions,
  createThreads,
  isLegalBranchName,
  type AgentAnswers,
  type AgentRunner,
  type AgentSessionKind,
  type Thread,
} from "../agent/index.ts";
import type { Clock } from "../clock.ts";
import type { Item, ItemDetail } from "../github/index.ts";
import { openImplementation, type Implementation, type RexRunner } from "../implement/index.ts";
import type { Poller } from "../poller/index.ts";
import { parseItemRef } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import type { SafeHtml } from "./html.ts";
import { sameOrigin } from "./same-origin.ts";
import {
  AGENT_COMMANDS,
  agentPanel,
  agentPath,
  handoffPath,
  HANDOFF_COMMAND,
  offersHandoff,
  threadButton,
  threadStartsFolded,
  type ThreadCommand,
} from "./thread.ts";

export interface AgentPanelDeps {
  store: Store;
  /** Reads an Item again when a run ends: the run just wrote it, so the page it came from is stale. */
  poller: Pick<Poller, "refreshItem">;
  /** Runs the Threads' and the Agent Sessions' prompts through the SDK; injected so tests never reach it. */
  agentRunner: AgentRunner;
  /** Stamps every record against the same time the store uses. */
  clock: Clock;
  /** Where a repository's Implementation would open, or null when it has nowhere to open. */
  implementation: (repo: string) => Implementation | null;
  /** Runs the rex CLI; injected so tests never reach the owner's Rex sessions. */
  rexRunner: RexRunner;
}

/** The two pieces of a page that belong to the Agent, and how the page opens with them. */
export interface AgentPanelParts {
  /** The Agent button, in the title line while folded and in the Panel's header while open. */
  button: SafeHtml;
  /** The Agent Panel: the Thread's conversation and the composer that continues it. */
  panel: SafeHtml;
  /** Whether the page opens with the Panel folded: there is nothing to open onto. */
  folded: boolean;
}

export interface AgentPanel {
  /** The Agent button, the Agent Panel, and whether the page opens with the panel folded. */
  parts(detail: ItemDetail): AgentPanelParts;
  /** A response for any path under /api/agent, /api/thread, /api/agent-panel or /api/implement; null for any other path. */
  route(request: Request, parts: readonly string[]): Promise<Response> | null;
}

/* ---------- the gates a command is offered behind ---------- */

/** The owner's own open PR: the gate every write to a PR shares. */
const isOwnOpenPr = (detail: ItemDetail): boolean =>
  detail.item.kind === "pr" && detail.item.state === "OPEN" && detail.viewerDidAuthor;

/** A branch name a command may carry; null is not one. */
const isCarriedRef = (ref: string | null): ref is string => ref !== null && isLegalBranchName(ref);

/**
 * Whether this PR gets the Update PR body button: one of the owner's own open PRs, whose head
 * branch a command may carry. The kind's route asks the same question before it starts anything,
 * so a detail it accepts carries the branch the prompt needs.
 */
const canUpdatePrBody = (detail: ItemDetail): detail is ItemDetail & { headRefName: string } =>
  isOwnOpenPr(detail) && isCarriedRef(detail.headRefName);

/**
 * Whether this PR gets the Resolve with agent button: one of the owner's own open PRs, whose
 * branch is the repository's own and is not also its base, and that conflicts with its base.
 * The run pushes `HEAD` to the head branch, so a fork's branch has no repository to land in,
 * and a head that is the base would push onto the base. The kind's route asks the same question
 * before it starts anything, so a detail it accepts carries both branches the prompt needs.
 */
const canResolveConflicts = (
  detail: ItemDetail,
): detail is ItemDetail & { headRefName: string; baseRefName: string } =>
  isOwnOpenPr(detail) &&
  !detail.isCrossRepository &&
  detail.merge?.mergeable === "CONFLICTING" &&
  isCarriedRef(detail.headRefName) &&
  isCarriedRef(detail.baseRefName) &&
  detail.headRefName !== detail.baseRefName;

/**
 * What one kind of Agent Session offers on the page: the gate its command is offered behind. The
 * run itself is this module's route, started by the composer's POST to the kind's own path.
 */
const AGENT_GATES: Record<AgentSessionKind, (detail: ItemDetail) => boolean> = {
  "pr-body": canUpdatePrBody,
  "resolve-conflicts": canResolveConflicts,
};

const AGENT_KINDS: readonly AgentSessionKind[] = ["pr-body", "resolve-conflicts"];

/** Where an Item's Implementation is opened: one POST, and the terminal takes it from there. */
const implementPath = (item: Item): string => `/api/implement/${item.repo}/${item.number}`;

/**
 * Whether this Item offers Implement: an open issue whose directory to open it in exists. Only an
 * issue is implemented — a pull request's work is already in flight.
 */
const canImplement = (detail: ItemDetail, implementation: Implementation | null): implementation is Implementation =>
  implementation !== null && detail.item.kind === "issue" && detail.item.state === "OPEN";

/**
 * Every slash command the Item offers now, in the order the panel lists them: the runs this page
 * can start, Implement when there is a directory to open the manager in, and Handoff once the
 * Thread has a session to hand over. Each carries the route its POST goes to, so the browser never
 * builds one.
 */
function threadCommands(detail: ItemDetail, implementation: Implementation | null, thread: Thread): ThreadCommand[] {
  const { repo, number } = detail.item;
  const commands: ThreadCommand[] = AGENT_KINDS.filter((kind) => AGENT_GATES[kind](detail)).map((kind) => ({
    command: AGENT_COMMANDS[kind],
    path: agentPath(repo, number, kind),
  }));
  if (canImplement(detail, implementation)) {
    commands.push({ command: "/implement", path: implementPath(detail.item), opens: implementation.directory });
  }
  if (offersHandoff(thread)) {
    commands.push({ command: HANDOFF_COMMAND, path: handoffPath(repo, number) });
  }
  return commands;
}

/* ---------- the prompts, and the gate each route asks again ---------- */

/**
 * The prompt each kind of run gets, or null when the Item does not qualify: the kind's own gate,
 * asked again here on the detail GitHub just answered with. Each kind shares its gate with the
 * command the Panel offers, so a button and its route cannot disagree about whether a run may start.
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

/* ---------- the words a Thread's routes refuse with ---------- */

/** Why a Thread refuses a message, by the state it is in: both mean one turn at a time. */
const THREAD_BUSY: Record<"running" | "waiting", string> = {
  running: "the agent is answering: wait for it to finish before asking again",
  waiting: "the agent asked a question: answer it before asking another",
};

/** Why a Thread refuses a Handoff it has nothing to continue. */
const NO_SESSION = "this Thread has no session to hand over: ask it something first";

/* ---------- the request bodies ---------- */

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

export function createAgentPanel(deps: AgentPanelDeps): AgentPanel {
  const { store, poller, agentRunner, clock, implementation, rexRunner } = deps;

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

  /**
   * The ref a panel route acts on: an `owner/name` and a number in a Tracked Repository, or the
   * 404 the guard refuses with. Every route below goes through it before it reads a record, starts
   * a run or opens a terminal, so none of them reaches a repository outside the Allowlist.
   */
  function panelRef(owner: string, name: string, rawNumber: string): { repo: string; number: number } | Response {
    const ref = parseItemRef(owner, name, rawNumber);
    if (ref === null || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });
    return ref;
  }

  /** The Agent button and the Agent Panel as both a load and a swap render them: one composition. */
  function partsOf(detail: ItemDetail): AgentPanelParts {
    const { repo, number } = detail.item;
    const thread = threads.get(repo, number);
    const agentSessions = sessions.list(repo, number);
    return {
      button: threadButton(thread, agentSessions),
      panel: agentPanel({ repo, number, thread, sessions: agentSessions, commands: threadCommands(detail, implementation(repo), thread) }),
      folded: threadStartsFolded(thread, agentSessions),
    };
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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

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
    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;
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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

    const result = sessions.dismiss(ref.repo, ref.number, kind);
    if (result === "dismissed") return new Response(null, { status: 204 });
    if (result === "running") return new Response(`a ${kind} run is still going for this pull request`, { status: 409 });
    return new Response("not found", { status: 404 });
  }

  /** GET /api/thread/<owner>/<name>/<n>: the Item's Thread, empty for an Item nobody asked about. */
  function threadStatus(owner: string, name: string, rawNumber: string): Response {
    const ref = panelRef(owner, name, rawNumber);
    return ref instanceof Response ? ref : Response.json(threads.get(ref.repo, ref.number));
  }

  /**
   * GET /api/agent-panel/<owner>/<name>/<n>: the Agent button and the Agent Panel as the Item page
   * renders them, so the browser updates them in place instead of reloading the page.
   */
  function panelSwap(owner: string, name: string, rawNumber: string): Response {
    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;
    const detail = store.getItem(ref.repo, ref.number)?.value;
    if (!detail) return new Response("not found", { status: 404 });
    const { button, panel } = partsOf(detail);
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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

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

    const ref = panelRef(owner, name, rawNumber);
    if (ref instanceof Response) return ref;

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

  /** The panel's answer to one request, or null when the path is not one of its routes. */
  function dispatch(request: Request, parts: readonly string[]): Response | Promise<Response> | null {
    const [head, a, b, c] = parts;
    if (head !== "api") return null;
    const readOnly = request.method === "GET" || request.method === "HEAD";
    /** The panel's read routes take GET and HEAD only: any other method is refused with those. */
    const get = (route: () => Response): Response =>
      readOnly ? route() : new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });

    if (a === "implement" && b && c && parts[4] && parts.length === 5) {
      return requestImplementation(b, c, parts[4], request);
    }
    if (a === "thread" && b && c && parts[4] && parts.length === 5) {
      return get(() => threadStatus(b, c, parts[4]!));
    }
    if (a === "agent-panel" && b && c && parts[4] && parts.length === 5) {
      return get(() => panelSwap(b, c, parts[4]!));
    }
    if (a === "thread" && b && c && parts[4] && parts.length === 6) {
      // The three writes of one Thread: a message, the answer to the question it is waiting on,
      // and the Handoff that continues its own session.
      if (request.method !== "POST") {
        return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
      }
      if (parts[5] === "messages") return postThreadMessage(b, c, parts[4]!, request);
      if (parts[5] === "answer") return answerThreadQuestion(b, c, parts[4]!, request);
      if (parts[5] === "handoff") return startThreadHandoff(b, c, parts[4]!, request);
      return new Response("not found", { status: 404 });
    }
    if (a === "agent" && b && isAgentKind(b) && c && parts[4] && parts[5] && parts.length === 6) {
      // POST starts the run, a read says where it stands, DELETE dismisses a finished one. Any
      // other method, or a bad number, answers before the registry is touched.
      if (request.method === "POST") return requestAgent(b, c, parts[4], parts[5], request);
      if (request.method === "DELETE") return dismissAgent(b, c, parts[4], parts[5], request);
      return readOnly
        ? agentStatus(b, c, parts[4], parts[5])
        : new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD, POST, DELETE" } });
    }
    return null;
  }

  return {
    parts: partsOf,
    route(request, parts) {
      const answer = dispatch(request, parts);
      return answer === null ? null : Promise.resolve(answer);
    },
  };
}
