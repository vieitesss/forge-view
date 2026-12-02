// Every Agent Session the website is running and has run, in memory and keyed by Item and kind:
// the latest run of each kind, the SDK session id for `claude --resume`, the final result and
// the actions the run refused. Each one is saved to the store, so a reload or a restart keeps it
// until the owner dismisses it. No route and no UI: part 2 reads this and forces the Item's
// refresh through `onFinish`.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "../clock.ts";
import { foldRepo, parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import type { AgentRunner, DeniedAction } from "./runner.ts";

/** The one prompt each kind of run gets: `pr-body` rewrites a body, `resolve-conflicts` merges. */
export type AgentSessionKind = "pr-body" | "resolve-conflicts";
export type AgentSessionState = "running" | "done" | "failed";

/** One run of one prompt for one Item. The registry hands out this object and keeps it live. */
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
export type DismissAgentSession = "dismissed" | "none" | "running";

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

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The kinds and states a record can carry; anything else is a shape this server never wrote. */
const KINDS: readonly string[] = ["pr-body", "resolve-conflicts"];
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
    KINDS.includes(session.kind as string) &&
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

/** Writes what a later, richer report needs into the denial already recorded for that call. */
const recordDenial = (session: AgentSession, denial: DeniedAction): void => {
  const recorded = session.denials.find((entry) => entry.id === denial.id);
  if (!recorded) {
    session.denials.push(denial);
    return;
  }
  // The SDK reports one denial twice: the event carries the message, the result carries the
  // input. Fold the second report into the first instead of listing the call twice.
  recorded.tool = denial.tool;
  if (Object.keys(denial.input).length > 0) recorded.input = denial.input;
  recorded.message = denial.message ?? recorded.message;
};

export function createAgentSessions({ runner, clock, store, onFinish }: AgentSessionsDeps): AgentSessions {
  const sessions = new Map<string, AgentSession>();
  // A repository name and a kind both refuse `:`, so one key never reads as another session's.
  const keyOf = (repo: string, number: number, kind: AgentSessionKind): string =>
    `${foldRepo(repo)}:${number}:${kind}`;

  /** Whether the Allowlist still holds the session's repository, as the store's own writes check. */
  const tracked = (repo: string): boolean => store.trackedRepositories().includes(foldRepo(repo));

  const save = (session: AgentSession): void => {
    // A run overtaken by a dismissal or a newer run is no longer the Item's session: it never
    // writes back, however it ends.
    if (sessions.get(keyOf(session.repo, session.number, session.kind)) !== session) return;
    // A repository outside the Allowlist keeps no record: the store refuses the row.
    store.putAgentSession(session.repo, keyOf(session.repo, session.number, session.kind), session);
  };

  // Nothing is running yet, so a record still `running` belongs to a server that stopped. It says
  // so, and it is never rerun; the id it saved is still there to resume by hand.
  for (const saved of store.agentSessions<AgentSession>(isAgentSession)) {
    sessions.set(keyOf(saved.repo, saved.number, saved.kind), saved);
    if (saved.state === "running") {
      saved.state = "failed";
      saved.error = STOPPED;
      saved.finishedAt = clock();
      save(saved);
    }
  }

  const end = (session: AgentSession, state: "done" | "failed", finish: { result?: string; error?: string }): void => {
    session.state = state;
    session.result = finish.result ?? null;
    session.error = finish.error ?? null;
    session.finishedAt = clock();
    save(session);
  };

  /**
   * The session held under `key`, if its repository is still in the Allowlist. An untrack forgets
   * a repository's records on disk, and the copy in memory goes with them: no read path serves a
   * session the owner removed, and a re-track starts clean.
   */
  const live = (key: string): AgentSession | undefined => {
    const session = sessions.get(key);
    if (session === undefined) return undefined;
    if (tracked(session.repo)) return session;
    sessions.delete(key);
    return undefined;
  };

  const run = async (session: AgentSession, prompt: string): Promise<void> => {
    try {
      const cwd = mkdtempSync(join(tmpdir(), "forge-view-agent-"));
      for await (const event of runner.run(prompt, { cwd })) {
        if (event.type === "session-id") {
          session.sessionId = event.id;
        } else if (event.type === "denied") {
          recordDenial(session, event.denial);
        } else if (event.type === "result") {
          end(session, "done", { result: event.text });
        } else {
          end(session, "failed", { error: event.message });
        }
        if (session.state !== "running") break;
        // Each step is saved too, so a run cut off by a restart still resumes by its id.
        save(session);
      }
      if (session.state === "running") end(session, "failed", { error: "the run ended without a result" });
    } catch (error) {
      end(session, "failed", { error: messageOf(error) });
    }
    onFinish?.(session);
  };

  return {
    start(input) {
      const key = keyOf(input.repo, input.number, input.kind);
      const running = live(key);
      if (running?.state === "running") return running;
      const session: AgentSession = {
        repo: input.repo,
        number: input.number,
        kind: input.kind,
        state: "running",
        sessionId: null,
        startedAt: clock(),
        finishedAt: null,
        result: null,
        error: null,
        denials: [],
      };
      sessions.set(key, session);
      // On disk before the first event, so a restart can mark it instead of losing it.
      save(session);
      void run(session, input.prompt);
      return session;
    },
    get(repo, number, kind) {
      return live(keyOf(repo, number, kind)) ?? null;
    },
    list(repo, number) {
      const id = foldRepo(repo);
      const found: AgentSession[] = [];
      for (const [key, session] of sessions) {
        if (foldRepo(session.repo) !== id || session.number !== number) continue;
        const kept = live(key);
        if (kept !== undefined) found.push(kept);
      }
      return found;
    },
    dismiss(repo, number, kind) {
      const key = keyOf(repo, number, kind);
      const session = live(key);
      if (!session) return "none";
      // A run still going has an agent process behind it: dismissing it would hide a live run.
      if (session.state === "running") return "running";
      sessions.delete(key);
      store.deleteAgentSession(key);
      return "dismissed";
    },
  };
}
