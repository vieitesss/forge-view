import { afterEach, expect, test } from "bun:test";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import { fakeRunner, inFlight, removeScratch, settle, yields } from "./fake-runner.ts";
import {
  createRecordLifecycle,
  STOPPED_BY_OWNER,
  type AgentRecord,
  type KeySpace,
  type RecordKind,
  type RunOutcome,
} from "./lifecycle.ts";
import type { AgentQuestion, AgentRunner } from "./runner.ts";

afterEach(removeScratch);

/** A record the tests drive: what every kind of Agent Session carries, plus the fields a run writes. */
interface Probe extends AgentRecord {
  state: "idle" | "running" | "waiting" | "done" | "failed";
  /** The run's final one line; null until it ends, and after a failure. */
  result: string | null;
  error: string | null;
  /** Milliseconds since the epoch, from the Clock: when the run ended. */
  finishedAt: number | null;
  /** The question the run stopped on; null unless it asked one. */
  question: AgentQuestion[] | null;
}

/** Whether a record is one the fixtures below wrote; a shape they never wrote is refused. */
const isProbe = (record: unknown): record is Probe => {
  if (typeof record !== "object" || record === null) return false;
  const probe = record as Partial<Probe>;
  return (
    typeof probe.repo === "string" &&
    typeof probe.number === "number" &&
    ["idle", "running", "waiting", "done", "failed"].includes(probe.state as string) &&
    (probe.sessionId === null || typeof probe.sessionId === "string") &&
    (probe.question === null || Array.isArray(probe.question))
  );
};

/** What a run's outcome leaves on a record: whether it ended well, its one line, and when. */
const end = (probe: Probe, outcome: RunOutcome, at: number): void => {
  probe.state = outcome.type === "result" ? "done" : "failed";
  probe.result = outcome.type === "result" ? outcome.text : null;
  probe.error = outcome.type === "error" ? outcome.message : outcome.type === "unfinished" ? "the run ended without a result" : null;
  probe.finishedAt = at;
};

/** One kind of the tests: the module owns its key and its run; this says what a run does to a record. */
const probeKind = (name: string, space: KeySpace): RecordKind<Probe> => ({
  name,
  space,
  valid: isProbe,
  create: (repo, number) => ({
    repo,
    number,
    sessionId: null,
    activity: [],
    state: "running",
    result: null,
    error: null,
    finishedAt: null,
    question: null,
  }),
  running: (probe) => probe.state === "running",
  stopped: (probe, at) => {
    probe.state = "failed";
    probe.error = "the server stopped while this run was going";
    probe.finishedAt = at;
  },
  end,
});

/**
 * A kind whose turns continue the record they are given and can stop to ask: a Thread's shape, with
 * the one question a turn may have open.
 */
const turnKind = (): RecordKind<Probe> => ({
  ...probeKind("thread", "prefix"),
  running: (probe) => probe.state === "running" || probe.state === "waiting",
  // The session the record names is the one its next turn continues.
  turn: (probe) => (probe.sessionId === null ? {} : { resume: probe.sessionId }),
  questions: {
    asked: (probe, questions) => {
      probe.state = "waiting";
      probe.question = questions;
    },
    answered: (probe) => {
      probe.question = null;
      probe.state = "running";
    },
  },
  // The same ending as any kind's, and the one question it had open closes with it.
  end: (probe, outcome, at) => {
    end(probe, outcome, at);
    probe.question = null;
  },
});

/** A store that has `acme/widgets` tracked: every record below is about one of its Items. */
const trackedStore = (): Store => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  return store;
};

/** What a caller asks for; the key it lands under is the module's business. */
const start = (number = 42, repo = "acme/widgets") => ({ repo, number, prompt: `Work on ${number}` });

/** Every record the store holds, whatever its shape: what a scan of either kind left behind. */
const rows = (store: Store): string[] =>
  ["acme/widgets:42:body", "acme/widgets:43:body", "thread:acme/widgets:42", "thread:acme/widgets:43"].filter(
    (key) => store.agentSession(key) !== null,
  );

/** A promise and the handle that settles it, for a test that lets a run go on when it says so. */
const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** Hands out the record when its run finishes, so a test waits for the end rather than sleeps. */
const ends = (): { ended: Promise<Probe>; onFinish: (record: Probe) => void } => {
  const { promise, resolve } = deferred<Probe>();
  return { ended: promise, onFinish: (record) => resolve(record) };
};

test("a scan of one kind never judges another kind's records", () => {
  const store = trackedStore();
  // Both layouts the store holds, one record of each kind, and one of each the fixtures never wrote.
  store.putAgentSession("acme/widgets", "acme/widgets:42:body", {
    repo: "acme/widgets",
    number: 42,
    sessionId: null,
    state: "done",
    result: "Done.",
    error: null,
    finishedAt: EPOCH,
    question: null,
  });
  store.putAgentSession("acme/widgets", "thread:acme/widgets:42", {
    repo: "acme/widgets",
    number: 42,
    sessionId: null,
    state: "done",
    question: null,
  });
  store.putAgentSession("acme/widgets", "acme/widgets:43:body", { old: true });
  store.putAgentSession("acme/widgets", "thread:acme/widgets:43", null);

  for (const [name, space] of [
    ["body", "suffix"],
    ["thread", "prefix"],
  ] as const) {
    createRecordLifecycle({ kind: probeKind(name, space), runner: fakeRunner(inFlight), clock: fakeClock(), store });
  }

  // Each kind dropped its own refused row, and neither touched the other's.
  expect(rows(store)).toEqual(["acme/widgets:42:body", "thread:acme/widgets:42"]);
});

test("a run whose repository left the Allowlist is not served, and its write leaves no row", () => {
  const store = trackedStore();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  });

  const record = lifecycle.start(start());
  expect(lifecycle.get("acme/widgets", 42)).toBe(record);
  expect(store.agentSession("acme/widgets:42:body")).toMatchObject({ state: "running" });

  store.untrack("acme/widgets");

  // A run in flight has no other copy, so one the Allowlist no longer holds is served by neither.
  expect(lifecycle.get("acme/widgets", 42)).toBeNull();
  expect(store.agentSession("acme/widgets:42:body")).toBeNull();
});

test("a turn the caller makes is the record a run continues, and the kind says what the run is told", () => {
  const store = trackedStore();
  // The record a Thread keeps between turns, already on disk with the session it resumes.
  const kept: Probe = {
    repo: "acme/widgets",
    number: 42,
    sessionId: "sdk-1",
    activity: [],
    state: "idle",
    result: "an earlier turn",
    error: null,
    finishedAt: EPOCH,
    question: null,
  };
  store.putAgentSession("acme/widgets", "thread:acme/widgets:42", kept);

  const runner = fakeRunner(inFlight);
  const lifecycle = createRecordLifecycle({ kind: turnKind(), runner, clock: fakeClock(), store });
  const record = lifecycle.start({ ...start(), record: { ...kept, state: "running", result: null } });

  // The record the caller made is the one driven, and it replaces the one it continues.
  expect(lifecycle.get("acme/widgets", 42)).toBe(record);
  expect(store.agentSession("thread:acme/widgets:42")).toEqual(record);
  // The turn continues the session its record names, rather than starting a new one.
  expect(runner.resumes).toEqual(["sdk-1"]);
});

test("a run stops on its question, and the owner's answer carries it on", async () => {
  const store = trackedStore();
  const fruits: AgentQuestion[] = [
    { question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "banana" }, { label: "cherry" }] },
  ];
  const runner = fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-1" };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(fruits);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}.` };
  });
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({ kind: turnKind(), runner, clock: fakeClock(), store, onFinish });

  lifecycle.start(start());
  // The question owns the turn, and is written down before the answer rather than after it.
  for (let i = 0; i < 100 && lifecycle.get("acme/widgets", 42)?.state !== "waiting"; i++) await settle();
  expect(store.agentSession("thread:acme/widgets:42")).toMatchObject({
    state: "waiting",
    question: fruits,
    sessionId: "sdk-1",
  });

  expect(lifecycle.answer("acme/widgets", 42, { "Which fruit?": "banana" })).toBe(true);

  expect(await ended).toMatchObject({ state: "done", result: "You chose banana.", question: null });
  // The question is answered once: a second answer has nothing open to resolve.
  expect(lifecycle.answer("acme/widgets", 42, { "Which fruit?": "cherry" })).toBe(false);
});

test("dismiss forgets a finished record and refuses a run still going", async () => {
  const store = trackedStore();
  const runner = fakeRunner(async function* () {
    yield { type: "result", text: "Done." };
  });
  const ended = new Promise<void>((resolve) => {
    const lifecycle = createRecordLifecycle({
      kind: probeKind("body", "suffix"),
      runner,
      clock: fakeClock(),
      store,
      onFinish: () => resolve(),
    });
    lifecycle.start(start());
  });
  await ended;

  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  });
  expect(lifecycle.dismiss("Acme/Widgets", 42)).toBe("dismissed");
  expect(lifecycle.get("acme/widgets", 42)).toBeNull();
  expect(rows(store)).toEqual([]);
  expect(lifecycle.dismiss("acme/widgets", 42)).toBe("none");

  lifecycle.start(start(43));
  expect(lifecycle.dismiss("acme/widgets", 43)).toBe("running");
  expect(lifecycle.get("acme/widgets", 43)?.state).toBe("running");
  // Refused, not forgotten: the running record is still on disk.
  expect(rows(store)).toEqual(["acme/widgets:43:body"]);
});

test("the fold records the session id and the result, and ends the record once", async () => {
  const clock = fakeClock();
  const runner = fakeRunner(
    yields([
      { type: "session-id", id: "sdk-1" },
      { type: "result", text: "Done." },
      // Nothing after the result is folded: the run ended on it.
      { type: "session-id", id: "sdk-2" },
    ]),
  );
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner,
    clock,
    store: trackedStore(),
    onFinish,
  });

  lifecycle.start(start());
  clock.advance(1500);

  expect(await ended).toMatchObject({
    state: "done",
    sessionId: "sdk-1",
    result: "Done.",
    error: null,
    finishedAt: EPOCH + 1500,
  });
  expect(lifecycle.get("acme/widgets", 42)).toMatchObject({ state: "done", result: "Done." });
});

test("a record written before Activity existed reads as a run that recorded none", () => {
  const store = trackedStore();
  // The shape the store already holds: a record with no `activity` field at all.
  store.putAgentSession("acme/widgets", "acme/widgets:42:body", {
    repo: "acme/widgets",
    number: 42,
    sessionId: "sdk-1",
    state: "done",
    result: "Done.",
    error: null,
    finishedAt: EPOCH,
    question: null,
  });

  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  });

  expect(lifecycle.get("acme/widgets", 42)?.activity).toEqual([]);
});

test("a record that still carries the refused calls an older run wrote reads as one without them", () => {
  const store = trackedStore();
  store.putAgentSession("acme/widgets", "acme/widgets:42:body", {
    repo: "acme/widgets",
    number: 42,
    sessionId: "sdk-1",
    denials: [{ id: "t1", tool: "Bash", input: {}, message: "auto mode blocked this" }],
    state: "done",
    result: "Done.",
    error: null,
    finishedAt: EPOCH,
    question: null,
  });

  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  });

  // The field is ignored: a refused call is its Activity entry's to say, and the run still reads.
  expect(lifecycle.get("acme/widgets", 42)).toMatchObject({ state: "done", result: "Done.", sessionId: "sdk-1" });
});

test("a record written without that field is still one this app wrote", () => {
  const store = trackedStore();
  store.putAgentSession("acme/widgets", "acme/widgets:42:body", {
    repo: "acme/widgets",
    number: 42,
    sessionId: "sdk-1",
    state: "done",
    result: "Done.",
    error: null,
    finishedAt: EPOCH,
    question: null,
  });

  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  });

  expect(lifecycle.get("acme/widgets", 42)).toMatchObject({ state: "done", result: "Done." });
});

test("the fold records each Activity entry with the clock's time, and marks a refused call where it is", async () => {
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(
      yields([
        { type: "session-id", id: "sdk-1" },
        { type: "activity", entry: { kind: "text", text: "Looking.", parent: null } },
        {
          type: "activity",
          entry: { kind: "tool", id: "b1", tool: "Bash", target: "git push", edit: null, blocked: null, parent: null },
        },
        { type: "blocked", id: "b1", tool: "Bash", message: "the classifier refused a push" },
        // The same refusal reported twice changes nothing, and its call is still one entry.
        { type: "blocked", id: "b1", tool: "Bash", message: "auto mode refused this call" },
        // A refusal whose call the stream never showed is an entry of its own, naming nothing.
        { type: "blocked", id: "w1", tool: "Write", message: "a rule refused it" },
        { type: "result", text: "Done." },
      ]),
    ),
    clock: fakeClock(),
    store: trackedStore(),
    onFinish,
  });

  lifecycle.start(start());

  expect(await ended).toMatchObject({
    activity: [
      { kind: "text", text: "Looking.", parent: null, at: EPOCH },
      {
        kind: "tool",
        id: "b1",
        tool: "Bash",
        target: "git push",
        edit: null,
        blocked: "the classifier refused a push",
        parent: null,
        at: EPOCH,
      },
      { kind: "tool", id: "w1", tool: "Write", target: null, edit: null, blocked: "a rule refused it", parent: null, at: EPOCH },
    ],
  });
});

test("a refusal the stream names before its call fills the one entry that call gets", async () => {
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(
      yields([
        { type: "session-id", id: "sdk-1" },
        // Auto mode refuses a subagent's call before its `tool_use` reaches the stream.
        { type: "blocked", id: "b1", tool: "Bash", message: "the classifier refused a push" },
        {
          type: "activity",
          entry: { kind: "tool", id: "b1", tool: "Bash", target: "git push", edit: null, blocked: null, parent: "t1" },
        },
        { type: "result", text: "Done." },
      ]),
    ),
    clock: fakeClock(),
    store: trackedStore(),
    onFinish,
  });

  lifecycle.start(start());

  expect((await ended).activity).toEqual([
    {
      kind: "tool",
      id: "b1",
      tool: "Bash",
      target: "git push",
      edit: null,
      blocked: "the classifier refused a push",
      parent: "t1",
      at: EPOCH,
    },
  ]);
});

test("the Activity shows on get while its run is still going", async () => {
  const gate = deferred<void>();
  const runner = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield { type: "activity", entry: { kind: "text", text: "Looking.", parent: null } };
    await gate.promise;
    yield { type: "result", text: "Done." };
  });
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner,
    clock: fakeClock(),
    store: trackedStore(),
  });

  lifecycle.start(start());
  for (let i = 0; i < 100 && lifecycle.get("acme/widgets", 42)?.activity.length !== 1; i++) await settle();

  expect(lifecycle.get("acme/widgets", 42)?.activity).toEqual([{ kind: "text", text: "Looking.", parent: null, at: EPOCH }]);
  gate.resolve();
});

test("a run that ends with no result is failed with the kind's own line", async () => {
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(yields([{ type: "session-id", id: "sdk-3" }])),
    clock: fakeClock(),
    store: trackedStore(),
    onFinish,
  });

  lifecycle.start(start());

  expect(await ended).toMatchObject({
    state: "failed",
    sessionId: "sdk-3",
    result: null,
    error: "the run ended without a result",
  });
});

test("a run dismissed while it is still cleaning up never writes its record back", async () => {
  const store = trackedStore();
  const cleanup = deferred<void>();
  const runner = fakeRunner(async function* () {
    try {
      yield { type: "result", text: "Done." };
    } finally {
      await cleanup.promise;
      throw new Error("cleanup failed");
    }
  });
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner,
    clock: fakeClock(),
    store,
    onFinish,
  });

  lifecycle.start(start());
  await settle();
  // The result is in and the record is on disk, and the run is still inside its cleanup.
  expect(store.agentSession("acme/widgets:42:body")).toMatchObject({ state: "done" });
  expect(lifecycle.dismiss("acme/widgets", 42)).toBe("dismissed");

  cleanup.resolve();
  await ended;

  // What the run did after it lost the record — here, failing — never brings the record back.
  expect(store.agentSession("acme/widgets:42:body")).toBeNull();
  expect(lifecycle.get("acme/widgets", 42)).toBeNull();
});

test("stopping a run ends its record at once, with the owner's words, and keeps its Activity", async () => {
  const store = trackedStore();
  const clock = fakeClock();
  const gate = deferred<void>();
  const runner = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield { type: "activity", entry: { kind: "text", text: "Looking.", parent: null } };
    await gate.promise;
    yield { type: "result", text: "Done." };
  });
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({ kind: probeKind("body", "suffix"), runner, clock, store, onFinish });

  lifecycle.start(start());
  for (let i = 0; i < 100 && lifecycle.get("acme/widgets", 42)?.activity.length !== 1; i++) await settle();

  clock.advance(500);
  expect(lifecycle.stop("acme/widgets", 42)).toBe("stopped");
  // Ended where it stood, without waiting for the stream: the Activity stays, and no result is invented.
  expect(store.agentSession("acme/widgets:42:body")).toMatchObject({
    sessionId: "sdk-1",
    state: "failed",
    result: null,
    error: STOPPED_BY_OWNER,
    finishedAt: EPOCH + 500,
    activity: [{ kind: "text", text: "Looking.", parent: null, at: EPOCH }],
  });
  // Nothing is in flight any more, so there is nothing left to stop.
  expect(lifecycle.stop("acme/widgets", 42)).toBe("none");

  gate.resolve();
  expect(await ended).toMatchObject({ state: "failed", error: STOPPED_BY_OWNER, result: null });
  expect(store.agentSession("acme/widgets:42:body")).toMatchObject({ error: STOPPED_BY_OWNER, result: null });
});

test("stopping a run waiting on a question closes the question, and the run goes with it", async () => {
  const fruits: AgentQuestion[] = [
    { question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "banana" }] },
  ];
  const runner = fakeRunner(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-1" };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(fruits);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}` };
  });
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({ kind: turnKind(), runner, clock: fakeClock(), store: trackedStore(), onFinish });

  lifecycle.start(start());
  for (let i = 0; i < 100 && lifecycle.get("acme/widgets", 42)?.state !== "waiting"; i++) await settle();
  expect(lifecycle.get("acme/widgets", 42)?.question).toEqual(fruits);

  expect(lifecycle.stop("acme/widgets", 42)).toBe("stopped");
  // The question is closed with the record, and the run is let go with no answer to wait for.
  expect(lifecycle.get("acme/widgets", 42)).toMatchObject({ state: "failed", error: STOPPED_BY_OWNER, question: null });
  expect(await ended).toMatchObject({ state: "failed", error: STOPPED_BY_OWNER, question: null, result: null });
});

test("stop answers none when no run is in flight, a finished one included", async () => {
  const store = trackedStore();
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(yields([{ type: "result", text: "Done." }])),
    clock: fakeClock(),
    store,
    onFinish,
  });

  expect(lifecycle.stop("acme/widgets", 42)).toBe("none");

  lifecycle.start(start());
  await ended;
  expect(lifecycle.get("acme/widgets", 42)?.state).toBe("done");
  expect(lifecycle.stop("acme/widgets", 42)).toBe("none");
});

test("stopping a repository's runs stops every Item's run of it, and leaves another repository's going", () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  store.track("acme/gadgets");
  const gate = deferred<void>();
  const runner = fakeRunner(async function* (prompt) {
    yield { type: "session-id", id: `sdk-${prompt}` };
    await gate.promise;
    yield { type: "result", text: "Done." };
  });
  const lifecycle = createRecordLifecycle({ kind: probeKind("body", "suffix"), runner, clock: fakeClock(), store });

  lifecycle.start(start(42));
  lifecycle.start(start(43));
  lifecycle.start(start(7, "acme/gadgets"));

  // Folded, as the Allowlist folds a repository: an untrack names it however the path did.
  lifecycle.stopRepo("ACME/Widgets");

  // Both of the repository's Items ended where they stood, with the owner's words, and neither has
  // a run in flight any more.
  for (const number of [42, 43]) {
    expect(store.agentSession(`acme/widgets:${number}:body`)).toMatchObject({ state: "failed", error: STOPPED_BY_OWNER });
    expect(lifecycle.stop("acme/widgets", number)).toBe("none");
  }
  // The other repository's run is untouched.
  expect(lifecycle.get("acme/gadgets", 7)).toMatchObject({ state: "running" });
  expect(store.agentSession("acme/gadgets:7:body")).toMatchObject({ state: "running" });
  gate.resolve();
});

test("events a stopped run still yields change nothing and save nothing", async () => {
  const store = trackedStore();
  const gate = deferred<void>();
  // A stream that ignores the abort and keeps talking, as the SDK's own may while it winds down.
  const runner: AgentRunner = {
    async *run() {
      yield { type: "session-id", id: "sdk-1" };
      await gate.promise;
      yield { type: "activity", entry: { kind: "text", text: "Late.", parent: null } };
      yield { type: "result", text: "Late result." };
    },
  };
  const { ended, onFinish } = ends();
  const lifecycle = createRecordLifecycle({ kind: probeKind("body", "suffix"), runner, clock: fakeClock(), store, onFinish });

  lifecycle.start(start());
  for (let i = 0; i < 100 && store.agentSession("acme/widgets:42:body") === null; i++) await settle();
  expect(lifecycle.stop("acme/widgets", 42)).toBe("stopped");
  const stopped = store.agentSession("acme/widgets:42:body");

  gate.resolve();
  expect(await ended).toMatchObject({ state: "failed", error: STOPPED_BY_OWNER, activity: [], result: null });
  // What it said after the stop changed nothing on disk.
  expect(store.agentSession("acme/widgets:42:body")).toEqual(stopped);
});

test("a record still going at startup is repaired by its kind, saved, and never rerun", async () => {
  const store = trackedStore();
  createRecordLifecycle({
    kind: probeKind("body", "suffix"),
    runner: fakeRunner(inFlight),
    clock: fakeClock(),
    store,
  }).start(start());
  await settle();

  const runner = fakeRunner(inFlight);
  const clock = fakeClock(EPOCH + 9000);
  const after = createRecordLifecycle({ kind: probeKind("body", "suffix"), runner, clock, store });

  expect(after.get("acme/widgets", 42)).toMatchObject({
    state: "failed",
    error: "the server stopped while this run was going",
    result: null,
    finishedAt: EPOCH + 9000,
  });
  expect(runner.prompts).toEqual([]);
  // Saved that way, so a further startup does not read it as running again.
  expect(store.agentSessions().map((row) => row.value)).toMatchObject([{ state: "failed", finishedAt: EPOCH + 9000 }]);
});
