import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import { fakeRunner, inFlight, removeScratch, settle, yields, type Script } from "./fake-runner.ts";
import { buildHandoffPrompt } from "./prompt.ts";
import { handoffDirectory, type AgentEvent, type AgentQuestion, type AgentRunner } from "./runner.ts";
import { createAgentSessions } from "./sessions.ts";
import { createThreads, type Threads, type ThreadsDeps } from "./threads.ts";

// Each run creates a real temp working directory for the agent; the fake runner removes them after
// each test. The store is in memory, so a restart is a second registry on the same one.
afterEach(removeScratch);

/** A run that reports its session id and then its one result. */
const says = (id: string, text: string): Script => yields([{ type: "session-id", id }, { type: "result", text }]);

/** The Activity event for a call, as a run reports it: no `at` until the lifecycle stamps one. */
const call = (id: string, tool: string, target: string, parent: string | null = null): AgentEvent => ({
  type: "activity",
  entry: {
    kind: "tool",
    id,
    tool,
    target,
    edit: tool === "Write" ? { path: target, hunks: [{ before: null, after: "# Handoff" }] } : null,
    blocked: null,
    parent,
  },
});

/** A run that asks its question once it has started, then answers with what the owner chose. */
const asks =
  (id: string, questions: AgentQuestion[]): Script =>
  async function* (_prompt, options) {
    yield { type: "session-id", id };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(questions);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}.` };
  };

/** A store that has `acme/widgets` tracked: every Thread below is about one of its Items. */
const trackedStore = (): Store => {
  const store = openStore(":memory:");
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

/** Waits for a state rather than sleeping for it: the lifecycle writes the state the test wants. */
const until = async (threads: Threads, state: string) => {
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
  expect(runner.prompts[0]).toContain("Never stash, reset or discard changes you did not make.");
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

test("an Item nobody asked about yet has an empty Thread", () => {
  const threads = createThreads(deps(fakeRunner(says("unused", "unused"))));

  expect(threads.get("acme/widgets", 7)).toEqual({
    repo: "acme/widgets",
    number: 7,
    state: "idle",
    sessionId: null,
    messages: [],
    activity: [],
    handoff: null,
    question: null,
    denials: [],
    error: null,
  });
});

test("a Thread written before Handoff existed still reads, and takes a turn like any other", async () => {
  const runner = fakeRunner(says("sdk-2", "It still does."));
  const store = trackedStore();
  // The shape the store already holds: a Thread that never had a Handoff has no field for one.
  store.putAgentSession("acme/widgets", "thread:acme/widgets:42", {
    repo: "acme/widgets",
    number: 42,
    state: "idle",
    sessionId: "sdk-1",
    messages: [
      { from: "owner", text: "What does it add?", at: EPOCH },
      { from: "agent", text: "It adds a widget.", at: EPOCH },
    ],
    question: null,
    denials: [],
    error: null,
  });
  const threads = createThreads(deps(runner, store));

  expect(threads.get("acme/widgets", 42)).toMatchObject({ state: "idle", sessionId: "sdk-1", handoff: null });

  expect(threads.post({ ...item, text: "Still?" })).toBe("posted");
  const done = await until(threads, "idle");
  expect(runner.resumes).toEqual(["sdk-1"]);
  expect(done.messages.map((message) => message.text)).toEqual([
    "What does it add?",
    "It adds a widget.",
    "Still?",
    "It still does.",
  ]);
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
    yield { type: "activity", entry: { kind: "text", text: "Writing the handoff.", parent: null } };
    yield call("w1", "Write", document);
    yield { type: "result", text: "I wrote the handoff." };
  });
  const threads = createThreads(deps(runner, store));

  expect(threads.handoff("acme/widgets", 42)).toBe("started");
  const thread = await until(threads, "idle");

  // The owner's own skill, on the session the Thread already had, told what to hand over, and
  // told that it — and no other turn — may write the one document it leaves behind.
  expect(runner.prompts).toEqual([buildHandoffPrompt("acme/widgets", 42, handoffDirectory())]);
  expect(runner.resumes).toEqual(["sdk-1"]);
  // The document is the Handoff; the run's reply is not a message of its own.
  expect(thread.handoff).toEqual({ state: "done", path: document, error: null, at: EPOCH });
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds a widget."]);
  // What the turn did is kept as its Activity, the document it wrote included.
  expect(thread.activity).toEqual([
    { kind: "text", text: "Writing the handoff.", parent: null, at: EPOCH },
    {
      kind: "tool",
      id: "w1",
      tool: "Write",
      target: document,
      edit: { path: document, hunks: [{ before: null, after: "# Handoff" }] },
      blocked: null,
      parent: null,
      at: EPOCH,
    },
  ]);
});

test("a Handoff takes the last Write its run made, and a subagent's Write is not one", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const earlier = join(tmpdir(), "earlier-forge-view.md");
  const last = join(tmpdir(), "last-forge-view.md");
  const nested = join(tmpdir(), "subagent-forge-view.md");
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield call("w1", "Write", earlier);
        yield call("w2", "Write", last);
        // A subagent's Write nests under the call that started it, and comes after them both: it
        // never names the document the owner is handed.
        yield call("t1", "Task", "write the handoff");
        yield call("w3", "Write", nested, "t1");
        yield { type: "result", text: "I wrote the handoff." };
      }),
      store,
    ),
  );
  expect(threads.handoff("acme/widgets", 42)).toBe("started");

  const thread = await until(threads, "idle");
  expect(thread.handoff).toEqual({ state: "done", path: last, error: null, at: EPOCH });
});

test("a Thread keeps one Activity list across its turns", async () => {
  const store = trackedStore();
  const first = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield { type: "activity", entry: { kind: "text", text: "Looking.", parent: null } };
        yield { type: "result", text: "It adds a widget." };
      }),
      store,
    ),
  );
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  // The next turn is a new run on the same Thread: what the last one did stays where it was.
  const threads = createThreads(deps(fakeRunner(yields([call("b1", "Bash", "bun test"), { type: "result", text: "It does." }])), store));
  threads.post({ ...item, text: "Still?" });
  const thread = await until(threads, "idle");

  expect(thread.activity).toEqual([
    { kind: "text", text: "Looking.", parent: null, at: EPOCH },
    { kind: "tool", id: "b1", tool: "Bash", target: "bun test", edit: null, blocked: null, parent: null, at: EPOCH },
  ]);
});

test("a Handoff whose only Write was a subagent's wrote no document of its own", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const nested = join(tmpdir(), "subagent-forge-view.md");
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield call("t1", "Task", "read the diff");
        // A subagent's Write is the subagent's work, not the document the owner is handed.
        yield call("w1", "Write", nested, "t1");
        yield { type: "result", text: "I could not write it." };
      }),
      store,
    ),
  );
  expect(threads.handoff("acme/widgets", 42)).toBe("started");

  const thread = await until(threads, "idle");
  expect(thread.handoff).toEqual({ state: "failed", path: null, error: "the run wrote no document", at: EPOCH });
});

test("an ordinary turn is not a Handoff, so it writes no document", async () => {
  const runner = fakeRunner(says("sdk-1", "It adds a widget."));
  const threads = createThreads(deps(runner));

  threads.post({ ...item, text: "What does it add?" });
  await until(threads, "idle");

  expect(runner.resumes).toEqual([null]);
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

test("a Handoff's Write that auto mode refused is no document, so the Handoff says it wrote none", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const document = join(tmpdir(), "handoff-forge-view.md");
  const threads = createThreads(
    deps(
      fakeRunner(
        yields([
          { type: "session-id", id: "sdk-1" },
          call("w1", "Write", document),
          { type: "blocked", id: "w1", tool: "Write", message: "auto mode refused this call" },
          { type: "result", text: "I could not write it." },
        ]),
      ),
      store,
    ),
  );
  expect(threads.handoff("acme/widgets", 42)).toBe("started");

  const thread = await until(threads, "idle");
  expect(thread.handoff).toEqual({ state: "failed", path: null, error: "the run wrote no document", at: EPOCH });
  // The refusal is the Activity's to show: the call is still there, blocked, and no document.
  expect(thread.activity).toContainEqual({
    kind: "tool",
    id: "w1",
    tool: "Write",
    target: document,
    edit: { path: document, hunks: [{ before: null, after: "# Handoff" }] },
    blocked: "auto mode refused this call",
    parent: null,
    at: EPOCH,
  });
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
        yield call("w1", "Write", document);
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

test("a Thread and a PR Body Update on one Item never judge each other's record, sweep included", async () => {
  const store = trackedStore();
  // Both kinds have a turn going, as a server that stopped left them.
  const started = createThreads(deps(fakeRunner(asks("sdk-1", fruits)), store));
  started.post({ ...item, text: "Which fruit?" });
  await until(started, "waiting");
  createAgentSessions({ runner: fakeRunner(inFlight), clock: fakeClock(), store }).start({
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    prompt: "Rewrite the body.",
  });
  await settle();

  // A restart sweeps both kinds: each repairs its own record, and neither touches the other's.
  createAgentSessions({ runner: fakeRunner(inFlight), clock: fakeClock(EPOCH + 5000), store });
  const threads = createThreads(deps(fakeRunner(inFlight), store));

  expect(store.agentSessions()).toHaveLength(2);
  const thread = threads.get("acme/widgets", 42);
  expect(thread.state).toBe("failed");
  expect(thread.error).toContain("died with the server");
  expect(store.agentSession("thread:acme/widgets:42")).toEqual(thread);
  expect(store.agentSession("acme/widgets:42:pr-body")).toMatchObject({
    kind: "pr-body",
    state: "failed",
    error: "the server stopped while this run was going",
    finishedAt: EPOCH + 5000,
  });
});

/** Waits for the Thread to have done something, rather than sleeping for it. */
const untilActivity = async (threads: Threads, entries: number) => {
  for (let i = 0; i < 100 && threads.get("acme/widgets", 42).activity.length < entries; i++) await settle();
  return threads.get("acme/widgets", 42);
};

/** A run that does one thing and then never ends, as a turn still working does not. */
const working = (): Script =>
  async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield call("b1", "Bash", "bun test");
    await new Promise<void>(() => {});
  };

test("a stopped Thread keeps its Activity and ends failed, and its next post resumes the session", async () => {
  const store = trackedStore();
  const runner = fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-1" };
    // The turn after the stop is the same session, carried on.
    if (options.resume !== undefined) {
      yield { type: "result", text: "Back to it." };
      return;
    }
    yield call("b1", "Bash", "bun test");
    await new Promise<void>(() => {});
  });
  const threads = createThreads(deps(runner, store));

  expect(threads.post({ ...item, text: "What does it add?" })).toBe("posted");
  const workingTurn = await untilActivity(threads, 1);
  expect(workingTurn.state).toBe("running");

  expect(threads.stop("acme/widgets", 42)).toBe("stopped");
  const stopped = threads.get("acme/widgets", 42);
  expect(stopped.state).toBe("failed");
  expect(stopped.error).toBe("You stopped this run.");
  // What it did before the stop is kept, and the question it never asked is no answer's to give.
  expect(stopped.activity).toEqual([
    { kind: "tool", id: "b1", tool: "Bash", target: "bun test", edit: null, blocked: null, parent: null, at: EPOCH },
  ]);
  expect(threads.answer("acme/widgets", 42, { "Which fruit?": "banana" })).toBe("none");
  expect(store.agentSession("thread:acme/widgets:42")).toMatchObject({ state: "failed", error: "You stopped this run." });

  // A stopped Thread is not a stuck one: the next post continues the same session.
  expect(threads.post({ ...item, text: "Where were we?" })).toBe("posted");
  const done = await until(threads, "idle");
  expect(runner.resumes).toEqual([null, "sdk-1"]);
  expect(done.error).toBeNull();
  expect(done.messages.map((message) => message.text)).toEqual([
    "What does it add?",
    "Where were we?",
    "Back to it.",
  ]);
  // Nothing is in flight between turns, so there is nothing to stop.
  expect(threads.stop("acme/widgets", 42)).toBe("none");
});

test("a stopped Handoff ends its own line failed with the owner's words, and leaves the Thread idle", async () => {
  const store = trackedStore();
  const first = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  first.post({ ...item, text: "What does it add?" });
  await until(first, "idle");

  const document = join(tmpdir(), "handoff-forge-view.md");
  const threads = createThreads(
    deps(
      fakeRunner(async function* () {
        yield { type: "session-id", id: "sdk-1" };
        yield call("w1", "Write", document);
        await new Promise<void>(() => {});
      }),
      store,
    ),
  );
  expect(threads.handoff("acme/widgets", 42)).toBe("started");
  await untilActivity(threads, 1);

  expect(threads.stop("acme/widgets", 42)).toBe("stopped");
  const thread = threads.get("acme/widgets", 42);
  // The Handoff's own line says it, so the Thread is ready for its next turn rather than failed twice.
  expect(thread.handoff).toEqual({ state: "failed", path: document, error: "You stopped this run.", at: EPOCH });
  expect(thread.state).toBe("idle");
  expect(thread.error).toBeNull();
  expect(threads.post({ ...item, text: "Still there?" })).toBe("posted");
});

test("reset forgets the Item's Thread alone, and an Item with none resets fine", async () => {
  const store = trackedStore();
  // The Item's PR Body Update is its own record: not the Thread's to forget.
  createAgentSessions({ runner: fakeRunner(inFlight), clock: fakeClock(), store }).start({
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    prompt: "Rewrite the body.",
  });
  await settle();

  const threads = createThreads(deps(fakeRunner(says("sdk-1", "It adds a widget.")), store));
  threads.post({ ...item, text: "What does it add?" });
  await until(threads, "idle");
  expect(threads.get("acme/widgets", 42).messages).toHaveLength(2);

  expect(threads.reset("acme/widgets", 42)).toBe("reset");
  // The Thread is gone from Forge View, and the session to resume with it: the next post starts empty.
  expect(store.agentSession("thread:acme/widgets:42")).toBeNull();
  expect(threads.get("acme/widgets", 42)).toMatchObject({ state: "idle", sessionId: null, messages: [] });
  expect(store.agentSession("acme/widgets:42:pr-body")).not.toBeNull();

  expect(threads.reset("acme/widgets", 43)).toBe("reset");
});

test("reset is refused while a turn runs or a question waits", async () => {
  const running = createThreads(deps(fakeRunner(inFlight)));
  running.post({ ...item, text: "What does it add?" });
  expect(running.reset("acme/widgets", 42)).toBe("running");
  expect(running.get("acme/widgets", 42).state).toBe("running");

  const threads = createThreads(deps(fakeRunner(asks("sdk-1", fruits))));
  threads.post({ ...item, text: "Which fruit?" });
  await until(threads, "waiting");
  expect(threads.reset("acme/widgets", 42)).toBe("waiting");
  // Refused, not forgotten: the question is still the owner's to answer.
  expect(threads.get("acme/widgets", 42).question).toEqual(fruits);
  expect(threads.answer("acme/widgets", 42, { "Which fruit?": "banana" })).toBe("answered");
  await until(threads, "idle");
  expect(threads.reset("acme/widgets", 42)).toBe("reset");
});
