// One Thread per Item: the owner asks, the agent answers, and the conversation continues across
// turns by resuming the same SDK session (docs/adr/0001). The lifecycle of its record — its key, its
// turns in memory, its sweep, its fold — is `lifecycle.ts`; this module says what a turn is and what
// it does to the record the Thread keeps. No route and no UI.

import type { Clock } from "../clock.ts";
import type { ItemKind } from "../github/types.ts";
import type { Store } from "../store/index.ts";
import {
  createRecordLifecycle,
  isTextOrNull,
  isTime,
  type RecordKind,
  type StopRun,
} from "./lifecycle.ts";
import { buildHandoffPrompt, buildThreadPrompt } from "./prompt.ts";
import {
  handoffDirectory,
  WRITE,
  type ActivityEntry,
  type AgentAnswers,
  type AgentQuestion,
  type AgentRunner,
} from "./runner.ts";

/**
 * Where a Thread stands: `idle` between turns, `running` while the agent answers, `waiting` while
 * a question of its own is open, and `failed` when the last turn did not finish.
 */
export type ThreadState = "idle" | "running" | "waiting" | "failed";

/** One thing said in the Thread: the owner asks, the agent answers. */
export interface ThreadMessage {
  from: "owner" | "agent";
  text: string;
  /** Milliseconds since the epoch, from the Clock. */
  at: number;
}

/**
 * The last Handoff the Thread ran: the document its skill wrote, or why it wrote none. A Handoff is
 * a turn of the Thread's own session, so its command is the owner's bubble and this is its one line.
 */
export interface ThreadHandoff {
  state: "running" | "done" | "failed";
  /** The document the turn's last top-level `Write` named; null while running, or when it wrote none. */
  path: string | null;
  /** Why a Handoff wrote no document; null unless it failed. */
  error: string | null;
  /** Milliseconds since the epoch, from the Clock: the line sits where its turn started. */
  at: number;
}

/** One conversation about one Item, kept for as long as the Item is tracked. */
export interface Thread {
  repo: string;
  number: number;
  state: ThreadState;
  /** For `claude --resume <id>`; null until the first turn's run reports it. */
  sessionId: string | null;
  /** What has been said, oldest first. */
  messages: ThreadMessage[];
  /** What the agent did, over every turn the Thread has run, oldest first (docs/adr/0005). */
  activity: ActivityEntry[];
  /** The last Handoff this Thread ran; null until one has. */
  handoff: ThreadHandoff | null;
  /** The question the run is waiting on; null unless the run asked one. */
  question: AgentQuestion[] | null;
  /** Why the last turn failed; null unless it did. */
  error: string | null;
}

/** What the owner's post carries: the Item it is about, and what they said. */
export interface PostThreadMessage {
  repo: string;
  number: number;
  /** Read from the Item, so the first turn's prompt names what it is about. */
  kind: ItemKind;
  title: string;
  text: string;
}

/** What `post` did, for the route: 202, or 409 with the state the Thread is in. */
export type PostThread = "posted" | "running" | "waiting";

/** What `answer` did, for the route: 202, or 409 when no question is open. */
export type AnswerThread = "answered" | "none";

/** What `handoff` did, for the route: 202, or the state that refused it. */
export type StartHandoff = "started" | "no-session" | "running" | "waiting";

/** What `reset` did, for the route: 204, or the state that refused it. */
export type ResetThread = "reset" | "running" | "waiting";

export interface Threads {
  /** The Item's Thread; one nobody has posted in yet is empty, so a page reads the same either way. */
  get(repo: string, number: number): Thread;
  /** Adds the owner's message and runs the turn, or refuses while the Thread is busy. */
  post(input: PostThreadMessage): PostThread;
  /** Resolves the open question, and the run carries on with the answers. */
  answer(repo: string, number: number, answers: AgentAnswers): AnswerThread;
  /** Continues the Thread's own session to write a Handoff, or refuses while it cannot. */
  handoff(repo: string, number: number): StartHandoff;
  /** Stops the turn the Thread is running or waiting on, keeping what it has done; `none` when neither. */
  stop(repo: string, number: number): StopRun;
  /** How many saved Threads the store holds for the repository: what untracking it would forget. */
  countRepo(repo: string): number;
  /** Stops every turn this process is driving for the repository, as untracking it does. */
  stopRepo(repo: string): void;
  /**
   * Forgets the Item's Thread from Forge View, so the next message starts an empty conversation.
   * Only the Thread's record goes: the Item's Agent Sessions, and Claude Code's own session files,
   * are nothing of this route's. Refused while a turn runs or waits.
   */
  reset(repo: string, number: number): ResetThread;
}

export interface ThreadsDeps {
  runner: AgentRunner;
  clock: Clock;
  /** Where each Thread's record is kept between reloads and restarts. */
  store: Store;
}

/** The states a record can carry; anything else is a shape this server never wrote. */
const STATES: readonly string[] = ["idle", "running", "waiting", "failed"];

/** The states a Handoff's own line can be in. */
const HANDOFF_STATES: readonly string[] = ["running", "done", "failed"];

/** Whether the Handoff a record carries is one this server wrote, or none at all. */
const isHandoff = (record: unknown): record is ThreadHandoff | null => {
  if (record === null) return true;
  if (typeof record !== "object") return false;
  const handoff = record as Partial<ThreadHandoff>;
  return (
    HANDOFF_STATES.includes(handoff.state as string) && isTextOrNull(handoff.path) && isTextOrNull(handoff.error) && isTime(handoff.at)
  );
};

/** Whether a record read from disk is a Thread this server wrote; anything else is a shape it never wrote. */
const isThread = (record: unknown): record is Thread => {
  if (typeof record !== "object" || record === null) return false;
  const thread = record as Partial<Thread>;
  return (
    STATES.includes(thread.state as string) &&
    isTextOrNull(thread.error) &&
    Array.isArray(thread.messages) &&
    // A record written before Handoff existed carries no field, and has had no Handoff.
    (thread.handoff === undefined || isHandoff(thread.handoff)) &&
    (thread.question === null || Array.isArray(thread.question))
  );
};

/** What a record still going at startup means: the run died with the server. */
const STOPPED = "the run died with the server: the server stopped before this turn finished";

/** What a Handoff says when its run ended with no document: nothing was written to continue from. */
const NO_DOCUMENT = "the run wrote no document";

/**
 * The document a Handoff's run left: the last top-level `Write` it made since its line began, and one
 * auto mode let through. A call a subagent made has a parent, and a refused call wrote nothing, so
 * neither counts as the Handoff's own document.
 */
const wroteSince = (thread: Thread, since: number): string | null => {
  for (let index = thread.activity.length - 1; index >= 0; index--) {
    const entry = thread.activity[index];
    if (entry?.kind !== "tool" || entry.parent !== null || entry.tool !== WRITE) continue;
    if (entry.blocked !== null) continue;
    if (entry.at >= since) return entry.target;
  }
  return null;
};

/** What a turn says when its run stopped without a reply: there is nothing to show the owner. */
const UNFINISHED = "the run ended without a reply";

/** The Thread a record has not been written for: empty, so a page reads the same either way. */
const empty = (repo: string, number: number): Thread => ({
  repo,
  number,
  state: "idle",
  sessionId: null,
  messages: [],
  activity: [],
  handoff: null,
  question: null,
  error: null,
});

/** What a turn of a Thread is, and what it does to the record the Thread keeps. */
const threadKind: RecordKind<Thread> = {
  name: "thread",
  // A Thread's keys begin with its kind, so the Agent Sessions that share the table keep theirs.
  space: "prefix",
  valid: isThread,
  // Every turn continues the one session.
  turn: (thread) => (thread.sessionId === null ? {} : { resume: thread.sessionId }),
  questions: {
    asked: (thread, questions) => {
      thread.state = "waiting";
      thread.question = questions;
    },
    answered: (thread) => {
      thread.question = null;
      thread.state = "running";
    },
  },
  // A question of its own is open, so the turn is still going: it is swept as one the server lost.
  running: (thread) => thread.state === "running" || thread.state === "waiting",
  stopped: (thread) => {
    thread.question = null;
    // A Handoff the server was writing died with it, and its own line is where that is said: the
    // Thread itself is ready for the next turn rather than reporting the same death twice.
    if (thread.handoff?.state === "running") {
      thread.handoff = { ...thread.handoff, state: "failed", error: STOPPED };
      thread.state = "idle";
      return;
    }
    thread.state = "failed";
    thread.error = STOPPED;
  },
  end: (thread, outcome, at) => {
    const handoff = thread.handoff;
    // A Handoff ends on its own line: the document its last `Write` named, or why it wrote none.
    if (handoff?.state === "running") {
      const why = outcome.type === "error" ? outcome.message : null;
      thread.state = "idle";
      thread.question = null;
      handoff.path = wroteSince(thread, handoff.at);
      if (why === null && handoff.path !== null) {
        handoff.state = "done";
      } else {
        handoff.state = "failed";
        handoff.error = why ?? NO_DOCUMENT;
      }
      return;
    }
    if (outcome.type === "result") {
      thread.state = "idle";
      thread.messages.push({ from: "agent", text: outcome.text, at });
    } else {
      thread.state = "failed";
      thread.error = outcome.type === "error" ? outcome.message : UNFINISHED;
    }
    thread.question = null;
  },
};

export function createThreads({ runner, clock, store }: ThreadsDeps): Threads {
  // One record per Item, one turn at a time, each turn continuing the session the record names: the
  // lifecycle keeps those runs, the sweep that repairs them and the fold over their events.
  const lifecycle = createRecordLifecycle({ kind: threadKind, runner, clock, store });

  /** The Item's Thread, with the field a record written before Handoff existed has no value for. */
  const read = (repo: string, number: number): Thread | null => {
    const thread = lifecycle.get(repo, number);
    // A record written before Handoff existed has no field yet: what it had was no Handoff.
    return thread === null ? null : { ...thread, handoff: thread.handoff ?? null };
  };

  return {
    get: (repo, number) => read(repo, number) ?? empty(repo, number),
    post(input) {
      const current = read(input.repo, input.number);
      if (current?.state === "running" || current?.state === "waiting") return current.state;
      const thread: Thread = {
        ...(current ?? empty(input.repo, input.number)),
        state: "running",
        question: null,
        error: null,
        messages: [...(current?.messages ?? []), { from: "owner", text: input.text, at: clock() }],
      };
      // A Thread's first turn states the Item and the rules; every later turn resumes the same
      // session, whose history already carries them, so it sends only what the owner said.
      const prompt =
        thread.sessionId === null
          ? buildThreadPrompt({
              repo: input.repo,
              number: input.number,
              kind: input.kind,
              title: input.title,
              question: input.text,
            })
          : input.text;
      lifecycle.start({ repo: input.repo, number: input.number, prompt, record: thread });
      return "posted";
    },
    answer(repo, number, answers) {
      // The question the run is waiting on is the lifecycle's; the Thread only says what an answer
      // does to its record.
      return lifecycle.answer(repo, number, answers) ? "answered" : "none";
    },
    handoff(repo, number) {
      const current = read(repo, number);
      if (current?.state === "running" || current?.state === "waiting") return current.state;
      // A Handoff continues the Thread's own session: with none there is nothing to hand over.
      if (current === null || current.sessionId === null) return "no-session";
      const thread: Thread = {
        ...current,
        state: "running",
        question: null,
        error: null,
        handoff: { state: "running", path: null, error: null, at: clock() },
      };
      // The owner's own `/handoff` skill, on the session the Thread already has, told what to hand
      // over and that this turn — and no other — may write the one document it leaves behind.
      lifecycle.start({ repo, number, prompt: buildHandoffPrompt(thread.repo, thread.number, handoffDirectory()), record: thread });
      return "started";
    },
    stop: (repo, number) => lifecycle.stop(repo, number),
    countRepo: (repo) => lifecycle.countRepo(repo),
    stopRepo: (repo) => lifecycle.stopRepo(repo),
    reset(repo, number) {
      const current = read(repo, number);
      // A turn still going is a live run: its record is not the page's to drop.
      if (current?.state === "running" || current?.state === "waiting") return current.state;
      // Only the Thread's own record goes: the Item's Agent Sessions keep theirs.
      lifecycle.dismiss(repo, number);
      return "reset";
    },
  };
}
