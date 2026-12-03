// One Thread per Item: the owner asks, the agent answers, and the conversation continues across
// turns by resuming the same SDK session (docs/adr/0001). The record is the owner's: it lives in
// the store, so a reload or a restart keeps the whole conversation. No route and no UI.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "../clock.ts";
import type { ItemKind } from "../github/types.ts";
import { foldRepo, parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { buildThreadPrompt } from "./prompt.ts";
import { recordDenial } from "./runner.ts";
import type { AgentAnswers, AgentQuestion, AgentRunner, DeniedAction } from "./runner.ts";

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
  /** The document the turn's approved write left; null while running, or when it wrote none. */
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
  /** The last Handoff this Thread ran; null until one has. */
  handoff: ThreadHandoff | null;
  /** The question the run is waiting on; null unless the run asked one. */
  question: AgentQuestion[] | null;
  /** The tool calls the run refused, in the order they were refused. */
  denials: DeniedAction[];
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

export interface Threads {
  /** The Item's Thread; one nobody has posted in yet is empty, so a page reads the same either way. */
  get(repo: string, number: number): Thread;
  /** Adds the owner's message and runs the turn, or refuses while the Thread is busy. */
  post(input: PostThreadMessage): PostThread;
  /** Resolves the open question, and the run carries on with the answers. */
  answer(repo: string, number: number, answers: AgentAnswers): AnswerThread;
  /** Continues the Thread's own session to write a Handoff, or refuses while it cannot. */
  handoff(repo: string, number: number): StartHandoff;
}

export interface ThreadsDeps {
  runner: AgentRunner;
  clock: Clock;
  /** Where each Thread's record is kept between reloads and restarts. */
  store: Store;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The states a record can carry; anything else is a shape this server never wrote. */
const STATES: readonly string[] = ["idle", "running", "waiting", "failed"];

/** The states a Handoff's own line can be in. */
const HANDOFF_STATES: readonly string[] = ["running", "done", "failed"];

const isTime = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): boolean => typeof value === "string";
const isTextOrNull = (value: unknown): boolean => value === null || isText(value);

/** Whether the Handoff a record carries is one this server wrote, or none at all. */
const isHandoff = (record: unknown): record is ThreadHandoff | null => {
  if (record === null) return true;
  if (typeof record !== "object") return false;
  const handoff = record as Partial<ThreadHandoff>;
  return (
    HANDOFF_STATES.includes(handoff.state as string) && isTextOrNull(handoff.path) && isTextOrNull(handoff.error) && isTime(handoff.at)
  );
};

/** Whether a record read from disk is a Thread this server wrote, as `isAgentSession` asks. */
const isThread = (record: unknown): record is Thread => {
  if (typeof record !== "object" || record === null) return false;
  const thread = record as Partial<Thread>;
  return (
    typeof thread.repo === "string" &&
    parseRepo(thread.repo) !== null &&
    typeof thread.number === "number" &&
    Number.isSafeInteger(thread.number) &&
    thread.number > 0 &&
    STATES.includes(thread.state as string) &&
    isTextOrNull(thread.sessionId) &&
    isTextOrNull(thread.error) &&
    Array.isArray(thread.messages) &&
    // A record written before Handoff existed carries no field, and has had no Handoff.
    (thread.handoff === undefined || isHandoff(thread.handoff)) &&
    (thread.question === null || Array.isArray(thread.question)) &&
    Array.isArray(thread.denials)
  );
};

/** What a record still `running` or `waiting` at startup means: the run died with the server. */
const STOPPED = "the run died with the server: the server stopped before this turn finished";

/** What a Handoff says when its run ended with no document: nothing was written to continue from. */
const NO_DOCUMENT = "the run wrote no document";

/**
 * The keys a Thread's record lives under. Agent Sessions' records share the table, so a scan names
 * the keys it owns and leaves a `pr-body` or `resolve-conflicts` record to the scan that owns it.
 */
const THREAD_KEY = "thread:";

/** One Thread this process is driving, and the resolver its open question waits on. */
interface Driving {
  thread: Thread;
  answer: ((answers: AgentAnswers) => void) | null;
}

export function createThreads({ runner, clock, store }: ThreadsDeps): Threads {
  // Only what the store cannot hold: the Threads this process is driving, and the resolver the
  // open question waits on. A finished record is read from the store, so the one place that
  // removes a repository's records — untrack — is also the one place that forgets its Threads.
  const live = new Map<string, Driving>();
  // A repository name refuses `:`, so one key never reads as another Item's Thread.
  const keyOf = (repo: string, number: number): string => `${THREAD_KEY}${foldRepo(repo)}:${number}`;

  const empty = (repo: string, number: number): Thread => ({
    repo,
    number,
    state: "idle",
    sessionId: null,
    messages: [],
    handoff: null,
    question: null,
    denials: [],
    error: null,
  });

  /** The record this process drives, else the one on disk, else null for a Thread never written. */
  const read = (repo: string, number: number): Thread | null => {
    const thread = live.get(keyOf(repo, number))?.thread ?? store.agentSession<Thread>(keyOf(repo, number), isThread);
    // A Thread written before Handoff existed has no field yet: what it had was no Handoff.
    return thread === null ? null : { ...thread, handoff: thread.handoff ?? null };
  };

  /**
   * Writes the record back, while it is still the one this process drives. An update is refused
   * when no record is there, so a Thread untracked mid-turn loses its record instead of regaining one.
   */
  const save = (thread: Thread): void => {
    if (live.get(keyOf(thread.repo, thread.number))?.thread !== thread) return;
    store.updateAgentSession(thread.repo, keyOf(thread.repo, thread.number), thread);
  };

  // Nothing is running yet, so a record still `running` or `waiting` belongs to a server that
  // stopped. It says so, and it is never resumed by itself; the session id it saved is kept, so
  // the owner's next post continues the same conversation.
  for (const saved of store.agentSessions<Thread>((key) => key.startsWith(THREAD_KEY), isThread)) {
    if (saved.state !== "running" && saved.state !== "waiting") continue;
    saved.question = null;
    const handoff = saved.handoff ?? null;
    // A Handoff the server was writing died with it, and its own line is where that is said: the
    // Thread itself is ready for the next turn rather than reporting the same death twice.
    if (handoff !== null && handoff.state === "running") {
      saved.handoff = { ...handoff, state: "failed", error: STOPPED };
      saved.state = "idle";
      store.putAgentSession(saved.repo, keyOf(saved.repo, saved.number), saved);
      continue;
    }
    saved.state = "failed";
    saved.error = STOPPED;
    store.putAgentSession(saved.repo, keyOf(saved.repo, saved.number), saved);
  }

  /** Ends a Handoff turn: the document its approved write left, or why it wrote none. */
  const finishHandoff = (thread: Thread, error: string | null): void => {
    const handoff = thread.handoff;
    if (handoff === null) return;
    thread.state = "idle";
    thread.question = null;
    if (handoff.path !== null && error === null) {
      handoff.state = "done";
    } else {
      handoff.state = "failed";
      handoff.error = error ?? NO_DOCUMENT;
    }
    save(thread);
  };

  /** Ends the turn: the agent's reply becomes a message, or the failure becomes the error. */
  const finish = (thread: Thread, reply: { text: string } | { error: string }): void => {
    if (thread.handoff?.state === "running") {
      finishHandoff(thread, "error" in reply ? reply.error : null);
      return;
    }
    if ("text" in reply) {
      thread.state = "idle";
      thread.messages.push({ from: "agent", text: reply.text, at: clock() });
    } else {
      thread.state = "failed";
      thread.error = reply.error;
    }
    thread.question = null;
    save(thread);
  };

  const run = async (entry: Driving, prompt: string): Promise<void> => {
    const thread = entry.thread;
    live.set(keyOf(thread.repo, thread.number), entry);
    const resume = thread.sessionId;
    try {
      const cwd = mkdtempSync(join(tmpdir(), "forge-view-thread-"));
      const events = runner.run(prompt, {
        cwd,
        ...(resume === null ? {} : { resume }),
        // A Handoff turn may write its one document; every other turn reads and answers.
        ...(thread.handoff?.state === "running" ? { handoff: true } : {}),
        // The question stops the turn where it is: the run waits on this promise until the owner
        // answers it, and then continues with what they chose. A turn has one question open at a
        // time; a second one, from a tool the model ran in parallel, is answered with nothing
        // rather than left waiting on an answer the Thread has nowhere to show.
        ask: (questions) => {
          if (thread.question !== null) return Promise.resolve({});
          return new Promise<AgentAnswers>((resolve) => {
            thread.state = "waiting";
            thread.question = questions;
            entry.answer = resolve;
            save(thread);
          });
        },
      });
      for await (const event of events) {
        if (event.type === "session-id") {
          thread.sessionId = event.id;
        } else if (event.type === "denied") {
          recordDenial(thread.denials, event.denial);
        } else if (event.type === "wrote") {
          // Only a Handoff turn approves a write, and its document is what its line shows.
          if (thread.handoff !== null) thread.handoff.path = event.path;
        } else if (event.type === "result") {
          finish(thread, { text: event.text });
        } else {
          finish(thread, { error: event.message });
        }
        if (thread.state !== "running") break;
        // Each step is saved too, so a restart marks the Thread instead of losing it.
        save(thread);
      }
      // A run that ends anywhere but a finished turn — the stream stopped, or a question was left
      // open — finishes the turn here: no Thread is left `waiting` on a resolver this process no
      // longer has, so the owner's next post starts a turn instead of meeting a 409 forever.
      if (thread.state !== "idle" && thread.state !== "failed") {
        // A run that stops without an end has no reply, and a Handoff no document.
        if (thread.handoff?.state === "running") finishHandoff(thread, null);
        else finish(thread, { error: "the run ended without a reply" });
      }
    } catch (error) {
      finish(thread, { error: messageOf(error) });
    } finally {
      live.delete(keyOf(thread.repo, thread.number));
    }
  };

  return {
    get(repo, number) {
      return read(repo, number) ?? empty(repo, number);
    },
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
      const first = current === null;
      const entry: Driving = { thread, answer: null };
      live.set(keyOf(thread.repo, thread.number), entry);
      // The one write that creates the record, on disk before the first event; every write after
      // it replaces that record.
      if (first) store.putAgentSession(thread.repo, keyOf(thread.repo, thread.number), thread);
      else save(thread);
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
      void run(entry, prompt);
      return "posted";
    },
    answer(repo, number, answers) {
      const entry = live.get(keyOf(repo, number));
      const resolve = entry?.answer;
      const thread = entry?.thread;
      if (entry === undefined || thread === undefined || resolve === null || resolve === undefined) return "none";
      entry.answer = null;
      thread.question = null;
      thread.state = "running";
      // The turn is saved before it carries on, so an answer is never lost to a restart.
      save(thread);
      resolve(answers);
      return "answered";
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
      const entry: Driving = { thread, answer: null };
      live.set(keyOf(thread.repo, thread.number), entry);
      save(thread);
      // The owner's own `/handoff` skill, on the session the Thread already has, told what to hand over.
      void run(entry, `/handoff Continue the work on ${thread.repo}#${thread.number}.`);
      return "started";
    },
  };
}
