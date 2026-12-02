// Every Agent Session the website is running, in memory and keyed by Item: one run per Item,
// the SDK session id for `claude --resume`, the final result and the actions the run refused.
// No route and no UI: part 2 reads this and forces the Item's refresh through `onFinish`.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "../clock.ts";
import { foldRepo } from "../repo-id.ts";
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

export interface AgentSessions {
  /** Starts the session, or returns the one already running for this Item. */
  start(input: StartAgentSession): AgentSession;
  /** The Item's current session, running or finished; null when none was started. */
  get(repo: string, number: number): AgentSession | null;
}

export interface AgentSessionsDeps {
  runner: AgentRunner;
  clock: Clock;
  /** Runs once per session when it finishes, so the caller can refresh the Item. */
  onFinish?: (session: AgentSession) => void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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

export function createAgentSessions({ runner, clock, onFinish }: AgentSessionsDeps): AgentSessions {
  const sessions = new Map<string, AgentSession>();
  const keyOf = (repo: string, number: number): string => `${foldRepo(repo)}:${number}`;

  const end = (session: AgentSession, state: "done" | "failed", finish: { result?: string; error?: string }): void => {
    session.state = state;
    session.result = finish.result ?? null;
    session.error = finish.error ?? null;
    session.finishedAt = clock();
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
          break;
        } else {
          end(session, "failed", { error: event.message });
          break;
        }
      }
      if (session.state === "running") end(session, "failed", { error: "the run ended without a result" });
    } catch (error) {
      end(session, "failed", { error: messageOf(error) });
    }
    onFinish?.(session);
  };

  return {
    start(input) {
      const key = keyOf(input.repo, input.number);
      const running = sessions.get(key);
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
      void run(session, input.prompt);
      return session;
    },
    get(repo, number) {
      return sessions.get(keyOf(repo, number)) ?? null;
    },
  };
}
