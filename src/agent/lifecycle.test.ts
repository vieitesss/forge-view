import { afterEach, expect, test } from "bun:test";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import { fakeRunner, inFlight, removeScratch, yields } from "./fake-runner.ts";
import { createRecordLifecycle, type AgentRecord, type KeySpace, type RecordKind } from "./lifecycle.ts";

afterEach(removeScratch);

/** A record the tests drive: what every kind of Agent Session carries, plus the fields a run writes. */
interface Probe extends AgentRecord {
  state: "running" | "done" | "failed";
  /** The run's final one line; null until it ends, and after a failure. */
  result: string | null;
  error: string | null;
  /** Milliseconds since the epoch, from the Clock: when the run ended. */
  finishedAt: number | null;
}

/** Whether a record is one the fixtures below wrote; a shape they never wrote is refused. */
const isProbe = (record: unknown): record is Probe => {
  if (typeof record !== "object" || record === null) return false;
  const probe = record as Partial<Probe>;
  return (
    typeof probe.repo === "string" &&
    typeof probe.number === "number" &&
    (probe.state === "running" || probe.state === "done" || probe.state === "failed") &&
    (probe.sessionId === null || typeof probe.sessionId === "string") &&
    Array.isArray(probe.denials)
  );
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
    denials: [],
    state: "running",
    result: null,
    error: null,
    finishedAt: null,
  }),
  running: (probe) => probe.state === "running",
  stopped: (probe, at) => {
    probe.state = "failed";
    probe.error = "the server stopped while this run was going";
    probe.finishedAt = at;
  },
  end: (probe, outcome, at) => {
    probe.state = "result" in outcome ? "done" : "failed";
    probe.result = "result" in outcome ? outcome.result : null;
    probe.error = "error" in outcome ? outcome.error : null;
    probe.finishedAt = at;
  },
  unfinished: "the run ended without a result",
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
    (key) => store.agentSession(key, () => true) !== null,
  );

/** A promise and the handle that settles it, for a test that lets a run go on when it says so. */
const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

/** Resolves once the run in flight has had its turn, so its record is on disk. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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
    denials: [],
    state: "done",
    result: "Done.",
    error: null,
    finishedAt: EPOCH,
  });
  store.putAgentSession("acme/widgets", "thread:acme/widgets:42", {
    repo: "acme/widgets",
    number: 42,
    sessionId: null,
    denials: [],
    state: "done",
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
  expect(store.agentSession("acme/widgets:42:body", () => true)).toMatchObject({ state: "running" });

  store.untrack("acme/widgets");

  // A run in flight has no other copy, so one the Allowlist no longer holds is served by neither.
  expect(lifecycle.get("acme/widgets", 42)).toBeNull();
  expect(store.agentSession("acme/widgets:42:body", () => true)).toBeNull();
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
});

test("the fold records the session id, the denials and the result, and ends the record once", async () => {
  const clock = fakeClock();
  const runner = fakeRunner(
    yields([
      { type: "session-id", id: "sdk-1" },
      { type: "denied", denial: { id: "t1", tool: "Bash", input: {}, message: "Blocked by auto mode." } },
      { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push" }, message: null } },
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
    // One call reported twice stays one action, carrying what the second report added.
    denials: [{ id: "t1", tool: "Bash", input: { command: "git push" }, message: "Blocked by auto mode." }],
  });
  expect(lifecycle.get("acme/widgets", 42)).toMatchObject({ state: "done", result: "Done." });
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
  expect(store.agentSession("acme/widgets:42:body", () => true)).toMatchObject({ state: "done" });
  expect(lifecycle.dismiss("acme/widgets", 42)).toBe("dismissed");

  cleanup.resolve();
  await ended;

  // What the run did after it lost the record — here, failing — never brings the record back.
  expect(store.agentSession("acme/widgets:42:body", () => true)).toBeNull();
  expect(lifecycle.get("acme/widgets", 42)).toBeNull();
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
  expect(store.agentSessions<Probe>()).toMatchObject([{ state: "failed", finishedAt: EPOCH + 9000 }]);
});
