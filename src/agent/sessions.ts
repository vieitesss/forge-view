// Every Agent Session the website is running and has run, keyed by Item and kind: the latest run of
// each kind, the SDK session id for `claude --resume`, the final result and the actions the run
// refused. The lifecycle of a record — its key, its runs in memory, its sweep, its fold — is
// `lifecycle.ts`; this module says what a run of each kind is and what its record holds. A run is in
// memory while this process drives it; its record is saved to the store, so a reload or a restart
// keeps it until the owner dismisses it. No route and no UI: part 2 reads this and forces the Item's
// refresh through `onFinish`.

import type { Clock } from "../clock.ts";
import type { Store } from "../store/index.ts";
import { createRecordLifecycle, isTextOrNull, isTime, type Dismissal, type RecordKind, type RecordLifecycle, type StopRun } from "./lifecycle.ts";
import type { ActivityEntry, AgentRunner } from "./runner.ts";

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
  /** What the run did, oldest first (docs/adr/0005). */
  activity: ActivityEntry[];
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
  /**
   * Stops the session's run, keeping what it has done so far: it ends failed with the owner's words,
   * and the next run of that kind starts afresh. `none` when this kind has no run in flight.
   */
  stop(repo: string, number: number, kind: AgentSessionKind): StopRun;
  /**
   * How many of that kind's saved sessions the store holds for the repository: what untracking it
   * would forget that GitHub cannot give back.
   */
  countRepo(repo: string, kind: AgentSessionKind): number;
  /** Stops every run of every kind this process is driving for the repository, as untracking it does. */
  stopRepo(repo: string): void;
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

/**
 * Whether a record read from disk is an Agent Session this server wrote. An older or foreign
 * shape has no fields to read, so it is skipped like an undecodable row instead of crashing
 * startup. The fields every kind carries are the lifecycle's to judge.
 */
const isAgentSession = (record: unknown): record is AgentSession => {
  if (typeof record !== "object" || record === null) return false;
  const session = record as Partial<AgentSession>;
  return (
    KINDS.some((kind) => kind === session.kind) &&
    STATES.includes(session.state as string) &&
    isTime(session.startedAt) &&
    (session.finishedAt === null || isTime(session.finishedAt)) &&
    isTextOrNull(session.result) &&
    isTextOrNull(session.error)
  );
};

/** What a record still `running` at startup means: the process that ran it is gone, so it never finishes. */
const STOPPED = "the server stopped while this run was going";

/** What a run that stopped without saying how it ended means: it has no result to show. */
const UNFINISHED = "the run ended without a result";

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
    activity: [],
  }),
  running: (session) => session.state === "running",
  stopped: (session, at) => {
    session.state = "failed";
    session.error = STOPPED;
    session.finishedAt = at;
  },
  end: (session, outcome, at) => {
    session.state = outcome.type === "result" ? "done" : "failed";
    session.result = outcome.type === "result" ? outcome.text : null;
    session.error = outcome.type === "error" ? outcome.message : outcome.type === "unfinished" ? UNFINISHED : null;
    session.finishedAt = at;
  },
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
    stop: (repo, number, kind) => byKind[kind].stop(repo, number),
    countRepo: (repo, kind) => byKind[kind].countRepo(repo),
    stopRepo: (repo) => {
      for (const kind of KINDS) byKind[kind].stopRepo(repo);
    },
  };
}
