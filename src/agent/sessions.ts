// Every Agent Session the website is running and has run, keyed by Item and kind: the latest run of
// each kind, the SDK session id for `claude --resume`, the final result and the actions the run
// refused. The lifecycle of a record — its key, its runs in memory, its sweep, its fold — is
// `lifecycle.ts`; this module says what a run of each kind is and what its record holds. A run is in
// memory while this process drives it; its record is saved to the store, so a reload or a restart
// keeps it until the owner dismisses it. No route and no UI: part 2 reads this and forces the Item's
// refresh through `onFinish`.

import type { Clock } from "../clock.ts";
import { parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { createRecordLifecycle, type Dismissal, type RecordKind, type RecordLifecycle } from "./lifecycle.ts";
import type { AgentRunner, DeniedAction } from "./runner.ts";

/** The one prompt each kind of run gets: `pr-body` rewrites a body, `resolve-conflicts` merges. */
export type AgentSessionKind = "pr-body" | "resolve-conflicts";
export type AgentSessionState = "running" | "done" | "failed";

/** One run of one prompt for one Item. The registry hands out this object while it drives the run. */
export interface AgentSession {
  /** `owner/name` of the Item's repository, as GitHub wrote it. */
  repo: string;
  number: number;
  kind: AgentSessionKind;
  state: AgentSessionState;
  /** For `claude --resume <id>`; null until the run reports it. */
  sessionId: string | null;
  /** Milliseconds since the epoch, from the Clock. */
  startedAt: number;
  finishedAt: number | null;
  /** The run's final one-line result; null until it ends, and after a failure. */
  result: string | null;
  /** Why the run failed; null unless it did. */
  error: string | null;
  /** The tool calls the run refused, in the order they were refused. */
  denials: DeniedAction[];
}

export interface StartAgentSession {
  repo: string;
  number: number;
  kind: AgentSessionKind;
  /** What to run; `buildPrBodyPrompt` and `buildResolveConflictsPrompt` build one for their kind. */
  prompt: string;
}

/** What `dismiss` did, for the route: 204, 404 and 409. */
export type DismissAgentSession = Dismissal;

export interface AgentSessions {
  /** Starts the session, or returns the one already running for this Item and kind. */
  start(input: StartAgentSession): AgentSession;
  /** The Item's session of that kind, running or finished; null when none was started. */
  get(repo: string, number: number, kind: AgentSessionKind): AgentSession | null;
  /** Every kind's session for the Item, in the order they were started. */
  list(repo: string, number: number): AgentSession[];
  /** Forgets a finished session, in memory and on disk; a running one is refused. */
  dismiss(repo: string, number: number, kind: AgentSessionKind): DismissAgentSession;
}

export interface AgentSessionsDeps {
  runner: AgentRunner;
  clock: Clock;
  /** Where each session's record is kept between reloads and restarts. */
  store: Store;
  /** Runs once per session when it finishes, so the caller can refresh the Item. */
  onFinish?: (session: AgentSession) => void;
}

/** Both kinds, in the order an Item's sessions are listed by. */
const KINDS: readonly AgentSessionKind[] = ["pr-body", "resolve-conflicts"];

/** The states a record can carry; anything else is a shape this server never wrote. */
const STATES: readonly string[] = ["running", "done", "failed"];
const isTime = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): boolean => typeof value === "string";
const isTextOrNull = (value: unknown): boolean => value === null || isText(value);

/**
 * Whether a record read from disk is an Agent Session this server wrote. An older or foreign
 * shape has no fields to read, so it is skipped like an undecodable row instead of crashing
 * startup.
 */
const isAgentSession = (record: unknown): record is AgentSession => {
  if (typeof record !== "object" || record === null) return false;
  const session = record as Partial<AgentSession>;
  return (
    typeof session.repo === "string" &&
    parseRepo(session.repo) !== null &&
    typeof session.number === "number" &&
    Number.isSafeInteger(session.number) &&
    session.number > 0 &&
    KINDS.some((kind) => kind === session.kind) &&
    STATES.includes(session.state as string) &&
    isTime(session.startedAt) &&
    (session.finishedAt === null || isTime(session.finishedAt)) &&
    isTextOrNull(session.sessionId) &&
    isTextOrNull(session.result) &&
    isTextOrNull(session.error) &&
    Array.isArray(session.denials)
  );
};

/** What a record still `running` at startup means: the process that ran it is gone, so it never finishes. */
const STOPPED = "the server stopped while this run was going";

/** What a run of one kind is, and what it does to its record: the two kinds differ only in their name. */
const sessionKind = (kind: AgentSessionKind): RecordKind<AgentSession> => ({
  name: kind,
  // An Agent Session's own keys end in their kind, so the Threads that share the table keep theirs.
  space: "suffix",
  valid: isAgentSession,
  create: (repo, number, at) => ({
    repo,
    number,
    kind,
    state: "running",
    sessionId: null,
    startedAt: at,
    finishedAt: null,
    result: null,
    error: null,
    denials: [],
  }),
  running: (session) => session.state === "running",
  stopped: (session, at) => {
    session.state = "failed";
    session.error = STOPPED;
    session.finishedAt = at;
  },
  end: (session, outcome, at) => {
    session.state = "result" in outcome ? "done" : "failed";
    session.result = "result" in outcome ? outcome.result : null;
    session.error = "error" in outcome ? outcome.error : null;
    session.finishedAt = at;
  },
  unfinished: "the run ended without a result",
});

export function createAgentSessions({ runner, clock, store, onFinish }: AgentSessionsDeps): AgentSessions {
  // One lifecycle per kind: each owns the keys and the runs in flight of its own kind, so a scan of
  // one never judges another kind's record.
  const byKind: Record<AgentSessionKind, RecordLifecycle<AgentSession>> = {
    "pr-body": createRecordLifecycle({ kind: sessionKind("pr-body"), runner, clock, store, onFinish }),
    "resolve-conflicts": createRecordLifecycle({ kind: sessionKind("resolve-conflicts"), runner, clock, store, onFinish }),
  };

  /** The Item's session of that kind: the run this process is driving, else the record on disk. */
  const get = (repo: string, number: number, kind: AgentSessionKind): AgentSession | null =>
    byKind[kind].get(repo, number);

  /** Both kinds run beside each other, so the time each started is what orders them. */
  const list = (repo: string, number: number): AgentSession[] =>
    KINDS.map((kind) => get(repo, number, kind))
      .filter((session): session is AgentSession => session !== null)
      .sort((a, b) => a.startedAt - b.startedAt);

  return {
    start: (input) => byKind[input.kind].start(input),
    get,
    list,
    dismiss: (repo, number, kind) => byKind[kind].dismiss(repo, number),
  };
}
