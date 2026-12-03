import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import type { AgentEvent, AgentQuestion, AgentRunOptions, AgentRunner } from "./runner.ts";
import { createAgentSessions } from "./sessions.ts";
import { createThreads, type Threads, type ThreadsDeps } from "./threads.ts";

// Each run creates a real temp working directory for the agent; the store is a real file, so
// "on disk" means on disk and a restart is a second registry on the same one.
const scratch: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-threads-"));
  scratch.push(dir);
  return dir;
};
const fileStore = (): Store => openStore(join(tempDir(), "forge-view.db"));
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** What one run of the run's script yields, given the prompt and what the host handed it. */
type Script = (prompt: string, options: AgentRunOptions) => AsyncIterable<AgentEvent>;

interface FakeRunner extends AgentRunner {
  /** Every prompt the registry sent, oldest first. */
  prompts: string[];
  /** The session each of those prompts was told to continue; null for the ones that started one. */
  resumes: Array<string | null>;
  /** Whether each run was told it is a Handoff, and may write its one document. */
  handoffs: boolean[];
}

/** A runner that plays the SDK: each run yields what the script yields, and nothing else. */
const fakeRunner = (script: Script): FakeRunner => {
  const prompts: string[] = [];
  const resumes: Array<string | null> = [];
  const handoffs: boolean[] = [];
  return {
    prompts,
    resumes,
    handoffs,
    run: (prompt, options) => {
      prompts.push(prompt);
      resumes.push(options.resume ?? null);
      handoffs.push(options.handoff === true);
      scratch.push(options.cwd);
      return script(prompt, options);
    },
  };
};

/** A run that reports its session id and then its one result. */
const says =
  (id: string, text: string): Script =>
  async function* () {
    yield { type: "session-id", id };
    yield { type: "result", text };
  };

/** A run that asks its question once it has started, then answers with what the owner chose. */
const asks =
  (id: string, questions: AgentQuestion[]): Script =>
  async function* (_prompt, options) {
    yield { type: "session-id", id };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(questions);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}.` };
  };

/** A run that never ends, as one waiting on the SDK does not. */
const inFlight: Script = async function* () {
  await new Promise<void>(() => {});
};

/** A store that has `acme/widgets` tracked: every Thread below is about one of its Items. */
const trackedStore = (): Store => {
  const store = fileStore();
  store.track("acme/widgets");
  return store;
};

const deps = (runner: AgentRunner, store: Store = trackedStore(), clock = fakeClock()): ThreadsDeps => ({
  runner,
  clock,
  store,
});

/** The Item a Thread is about, as the route hands it over. */
const item = { repo: "acme/widgets", number: 42, kind: "issue" as const, title: "Add the widget" };

/** Resolves once the run in flight has had its turn, so its record is on disk. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Waits for a state rather than sleeping for it: the registry writes the state the test wants. */
const until = async (threads: Threads, state: string, store?: Store) => {
  for (let i = 0; i < 100; i++) {
    const thread = threads.get("acme/widgets", 42);
    if (thread.state === state) return thread;
    await settle();
  }
  throw new Error(`${state} never came: the Thread is ${threads.get("acme/widgets", 42).state}`);
};

test("a post answers with the agent's reply, under the Item's first-turn prompt", async () => {
  const runner = fakeRunner(says("sdk-1", "It adds a widget."));
  const threads = createThreads(deps(runner));

  expect(threads.post({ ...item, text: "What does it add?" })).toBe("posted");

  const thread = await until(threads, "idle");
  expect(thread.messages).toEqual([
    { from: "owner", text: "What does it add?", at: EPOCH },
    { from: "agent", text: "It adds a widget.", at: EPOCH },
  ]);
  expect(thread.sessionId).toBe("sdk-1");
  expect(thread.error).toBeNull();
  expect(thread.question).toBeNull();
  expect(runner.prompts).toHaveLength(1);
  expect(runner.prompts[0]).toContain("acme/widgets#42");
  expect(runner.prompts[0]).toContain("an issue: Add the widget");
  expect(runner.prompts[0]).toContain("Never commit, push, switch branches, reset, stash");
  expect(runner.prompts[0]!.endsWith("What does it add?")).toBe(true);
  expect(runner.resumes).toEqual([null]);
});

test("a second post resumes the first session and keeps the whole conversation", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "First answer.")), store));
  first.post({ ...item, text: "First question?" });
  await until(first, "idle");

  // A second registry on the same store is a restart: the session to continue is on disk.
  const runner = fakeRunner(says("sdk-1", "Second answer."));
  const threads = createThreads(deps(runner, store));
  expect(threads.post({ ...item, text: "Second question?" })).toBe("posted");
  const thread = await until(threads, "idle");

  expect(runner.prompts).toEqual(["Second question?"]);
  expect(runner.resumes).toEqual(["sdk-1"]);
  expect(thread.messages.map((message) => message.text)).toEqual([
    "First question?",
    "First answer.",
    "Second question?",
    "Second answer.",
  ]);
});

/** The one question the asking runs put to the owner. */
const fruits: AgentQuestion[] = [
  { question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "banana" }, { label: "cherry" }] },
];

test("a question stops the turn, and the owner's answer carries it on", async () => {
  const threads = createThreads(deps(fakeRunner(asks("sdk-1", fruits))));
  threads.post({ ...item, text: "Which fruit should the widget show?" });

  const waiting = await until(threads, "waiting");
  expect(waiting.question).toEqual(fruits);
  expect(waiting.sessionId).toBe("sdk-1");
  expect(waiting.messages.map((message) => message.text)).toEqual(["Which fruit should the widget show?"]);

  expect(threads.answer("acme/widgets", 42, { "Which fruit?": "banana" })).toBe("answered");
  const done = await until(threads, "idle");
  expect(done.question).toBeNull();
  expect(done.messages[1]).toEqual({ from: "agent", text: "You chose banana.", at: EPOCH });
  // The question is answered once: a second answer has nothing open to resolve.
  expect(threads.answer("acme/widgets", 42, { "Which fruit?": "cherry" })).toBe("none");
});

test("a post is refused while the turn is going and while a question is open", async () => {
  const threads = createThreads(deps(fakeRunner(asks("sdk-1", fruits))));
  threads.post({ ...item, text: "Which fruit?" });

  expect(threads.post({ ...item, text: "Another?" })).toBe("running");
  await until(threads, "waiting");
  expect(threads.post({ ...item, text: "Another?" })).toBe("waiting");

  threads.answer("acme/widgets", 42, { "Which fruit?": "banana" });
  await until(threads, "idle");
  expect(threads.get("acme/widgets", 42).messages).toHaveLength(2);
});

test("a refused tool call is recorded, never approved, with the input its two reports carry", async () => {
  const refusal = { id: "toolu_1", tool: "Bash", input: { command: "git commit -m x" }, message: "auto mode refused it" };
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        // The SDK reports one refusal twice: the event carries the message, the result the input.
        yield { type: "denied", denial: { id: "toolu_1", tool: "Bash", input: {}, message: "auto mode refused it" } };
        yield { type: "denied", denial: refusal };
        yield { type: "result", text: "I could not commit." };
      }),
    ),
  );

  threads.post({ ...item, text: "Commit this for me." });

  const thread = await until(threads, "idle");
  expect(thread.denials).toEqual([refusal]);
});

test("a restart fails a Thread it finds waiting on a question, and the next post resumes its session", async () => {
  const store = trackedStore();
  const started = createThreads(deps(fakeRunner(asks("sdk-1", fruits)), store));
  started.post({ ...item, text: "Which fruit?" });
  await until(started, "waiting");

  // The server that drove that run is gone: the same store, a fresh registry.
  const runner = fakeRunner(says("sdk-1", "Banana it is."));
  const threads = createThreads(deps(runner, store));
  const failed = threads.get("acme/widgets", 42);
  expect(failed.state).toBe("failed");
  expect(failed.error).toContain("died with the server");
  expect(failed.question).toBeNull();
  expect(failed.sessionId).toBe("sdk-1");
  expect(failed.messages.map((message) => message.text)).toEqual(["Which fruit?"]);

  expect(threads.post({ ...item, text: "Where were we?" })).toBe("posted");
  const thread = await until(threads, "idle");
  expect(thread.error).toBeNull();
  expect(runner.resumes).toEqual(["sdk-1"]);
  expect(thread.messages.map((message) => message.text)).toEqual(["Which fruit?", "Where were we?", "Banana it is."]);
});

test("a run whose stream ends with a question open fails the turn, and the next post resumes the session", async () => {
  const runner = fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-1" };
    // The first run ends with its question open, as a run whose stream stops does; the next turn's
    // run answers, so the Thread is shown to carry on.
    if (options.resume === undefined) {
      void options.ask?.(fruits);
      return;
    }
    yield { type: "result", text: "Banana it is." };
  });
  const threads = createThreads(deps(runner));
  expect(threads.post({ ...item, text: "Which fruit?" })).toBe("posted");

  const failed = await until(threads, "failed");
  expect(failed.error).toBe("the run ended without a reply");
  expect(failed.question).toBeNull();
  expect(failed.sessionId).toBe("sdk-1");
  // No resolver is left listening, so the stale question is refused instead of reviving a dead run.
  expect(threads.answer("acme/widgets", 42, { "Which fruit?": "banana" })).toBe("none");

  // The owner is not stuck: the next post starts a new turn, continuing the same session.
  expect(threads.post({ ...item, text: "Where were we?" })).toBe("posted");
  const done = await until(threads, "idle");
  expect(done.error).toBeNull();
  expect(runner.resumes).toEqual([null, "sdk-1"]);
  expect(done.messages.map((message) => message.text)).toEqual(["Which fruit?", "Where were we?", "Banana it is."]);
});

test("a restart fails a Thread it finds running, with the error that says why", async () => {
  const store = trackedStore();
  const started = createThreads(deps(fakeRunner(inFlight), store));
  started.post({ ...item, text: "Still going?" });
  expect(started.get("acme/widgets", 42).state).toBe("running");

  const threads = createThreads(deps(fakeRunner(inFlight), store));

  const failed = threads.get("acme/widgets", 42);
  expect(failed.state).toBe("failed");
  expect(failed.error).toContain("died with the server");
  expect(failed.messages.map((message) => message.text)).toEqual(["Still going?"]);
});

test("an Item nobody asked about yet has an empty Thread", () => {
  const threads = createThreads(deps(fakeRunner(says("unused", "unused"))));

  expect(threads.get("acme/widgets", 7)).toEqual({
    repo: "acme/widgets",
    number: 7,
    state: "idle",
    sessionId: null,
    messages: [],
    handoff: null,
    question: null,
    denials: [],
    error: null,
  });
});

test("a turn the SDK fails records the error, and the session it had is still the one to resume", async () => {
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield { type: "error", message: "the model was rate limited" };
      }),
    ),
  );

  threads.post({ ...item, text: "Hello?" });

  const thread = await until(threads, "failed");
  expect(thread.error).toBe("the model was rate limited");
  expect(thread.sessionId).toBe("sdk-1");
  expect(thread.messages.map((message) => message.text)).toEqual(["Hello?"]);
});

test("a Handoff continues the Thread's own session and records the document it wrote", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const document = join(tmpdir(), "handoff-forge-view.md");
  const runner = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield { type: "wrote", path: document };
    yield { type: "result", text: "I wrote the handoff." };
  });
  const threads = createThreads(deps(runner, store));

  expect(threads.handoff("acme/widgets", 42)).toBe("started");
  const thread = await until(threads, "idle");

  // The owner's own skill, on the session the Thread already had, told what to hand over, and
  // told that it — and no other turn — may write the one document it leaves behind.
  expect(runner.prompts).toEqual(["/handoff Continue the work on acme/widgets#42."]);
  expect(runner.resumes).toEqual(["sdk-1"]);
  expect(runner.handoffs).toEqual([true]);
  // The document is the Handoff; the run's reply is not a message of its own.
  expect(thread.handoff).toEqual({ state: "done", path: document, error: null, at: EPOCH });
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds a widget."]);
});

test("an ordinary turn is never told it may write", async () => {
  const runner = fakeRunner(says("sdk-1", "It adds a widget."));
  const threads = createThreads(deps(runner));

  threads.post({ ...item, text: "What does it add?" });
  await until(threads, "idle");

  expect(runner.handoffs).toEqual([false]);
});

test("a Handoff is refused with no session to continue, and while the Thread is running", async () => {
  const runner = fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-1" };
    if (options.resume === undefined) {
      yield { type: "result", text: "It adds a widget." };
      return;
    }
    await new Promise<void>(() => {});
  });
  const threads = createThreads(deps(runner));

  // Nothing to hand over before the Thread's first answer.
  expect(threads.handoff("acme/widgets", 42)).toBe("no-session");

  threads.post({ ...item, text: "What does it add?" });
  await until(threads, "idle");
  expect(threads.handoff("acme/widgets", 42)).toBe("started");
  // One turn at a time: a Handoff already going is not started twice.
  expect(threads.handoff("acme/widgets", 42)).toBe("running");
  expect(runner.prompts).toHaveLength(2);
});

test("a Handoff waits while the agent's question is open", async () => {
  const threads = createThreads(deps(fakeRunner(asks("sdk-1", fruits))));
  threads.post({ ...item, text: "Which fruit?" });

  const waiting = await until(threads, "waiting");
  expect(waiting.sessionId).toBe("sdk-1");
  // The question owns the turn, so the Handoff is refused until the owner answers it.
  expect(threads.handoff("acme/widgets", 42)).toBe("waiting");
});

test("a Handoff whose run wrote no document says so, and the Thread takes another turn", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const threads = createThreads(deps(fakeRunner(says("sdk-1", "I could not write it.")), store));
  expect(threads.handoff("acme/widgets", 42)).toBe("started");

  const thread = await until(threads, "idle");
  expect(thread.handoff).toEqual({ state: "failed", path: null, error: "the run wrote no document", at: EPOCH });
  // The Thread itself is fine: only the Handoff wrote nothing, and the owner can ask again.
  expect(thread.error).toBeNull();
  expect(threads.post({ ...item, text: "Where were we?" })).toBe("posted");
  await until(threads, "idle");
});

test("a Handoff the run fails says why, and keeps the document it had written", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const document = join(tmpdir(), "handoff-forge-view.md");
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield { type: "wrote", path: document };
        yield { type: "error", message: "the model was rate limited" };
      }),
      store,
    ),
  );
  expect(threads.handoff("acme/widgets", 42)).toBe("started");

  const thread = await until(threads, "idle");
  expect(thread.handoff).toEqual({ state: "failed", path: document, error: "the model was rate limited", at: EPOCH });
});

test("a restart fails the Handoff it finds running, and leaves the Thread ready", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const started = createThreads(deps(fakeRunner(inFlight), store));
  expect(started.handoff("acme/widgets", 42)).toBe("started");
  expect(started.get("acme/widgets", 42).handoff?.state).toBe("running");

  // The server that drove that run is gone: the same store, a fresh registry.
  const threads = createThreads(deps(fakeRunner(inFlight), store));
  const thread = threads.get("acme/widgets", 42);

  expect(thread.handoff?.state).toBe("failed");
  expect(thread.handoff?.error).toContain("died with the server");
  // The Handoff's line says it, so the Thread is not left failed and busy for the same death.
  expect(thread.state).toBe("idle");
  expect(threads.post({ ...item, text: "Still there?" })).toBe("posted");
});

test("a Thread registry leaves the Agent Session records of the other kinds alone", async () => {
  const store = trackedStore();
  // One finished pr-body run's record, in the table the Threads share with it.
  const session = {
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    state: "done",
    sessionId: "sdk-9",
    startedAt: EPOCH,
    finishedAt: EPOCH,
    result: "Rewrote the body.",
    error: null,
    denials: [],
  };
  store.putAgentSession("acme/widgets", "acme/widgets:42:pr-body", session);

  createThreads(deps(fakeRunner(says("unused", "unused")), store));

  expect(store.agentSession("acme/widgets:42:pr-body")).toEqual(session);
});

test("an Agent Session registry leaves the Thread records alone", async () => {
  const store = trackedStore();
  const threads = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  threads.post({ ...item, text: "What does it add?" });
  await until(threads, "idle");

  createAgentSessions({ runner: fakeRunner(says("unused", "unused")), clock: fakeClock(), store });

  expect(store.agentSession("thread:acme/widgets:42")).toEqual(threads.get("acme/widgets", 42));
});
