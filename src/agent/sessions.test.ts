import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import { fakeRunner, inFlight, removeScratch, yields } from "./fake-runner.ts";
import { createAgentSessions, type AgentSession } from "./sessions.ts";

// Every session creates a real temp working directory for the agent, and the store tests use a
// real file so "on disk" means on disk.
const scratch: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-sessions-"));
  scratch.push(dir);
  return dir;
};
const fileStore = (): Store => openStore(join(tempDir(), "forge-view.db"));
afterEach(() => {
  removeScratch();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Hands out finished sessions in order, one `next()` each: the registry's end signal. */
const finishWatcher = () => {
  const queue: AgentSession[] = [];
  const waiters: Array<(session: AgentSession) => void> = [];
  return {
    onFinish: (session: AgentSession): void => {
      const waiter = waiters.shift();
      if (waiter) waiter(session);
      else queue.push(session);
    },
    next: (): Promise<AgentSession> => {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
};

/** A store that has `acme/widgets` tracked: every session below is about one of its Items. */
const trackedStore = (): Store => {
  const store = fileStore();
  store.track("acme/widgets");
  return store;
};

const start = (number = 42, kind: "pr-body" | "resolve-conflicts" = "pr-body") => ({
  repo: "acme/widgets",
  number,
  kind,
  prompt: kind === "pr-body" ? `Update PR ${number}` : `Resolve conflicts in PR ${number}`,
});

test("a pr-body session records its SDK session id, result and Clock times", async () => {
  const clock = fakeClock();
  const runner = fakeRunner(
    yields([
      { type: "session-id", id: "sdk-1" },
      { type: "result", text: "Rewrote the body." },
    ]),
  );
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock, store: trackedStore(), onFinish });

  const started = sessions.start(start());
  expect(started).toMatchObject({
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    state: "running",
    sessionId: null,
    startedAt: EPOCH,
    finishedAt: null,
    result: null,
    error: null,
    denials: [],
  });
  expect(runner.prompts).toEqual(["Update PR 42"]);

  clock.advance(1500);
  const done = await next();
  expect(done.state).toBe("done");
  expect(done.sessionId).toBe("sdk-1");
  expect(done.result).toBe("Rewrote the body.");
  expect(done.error).toBeNull();
  expect(done.finishedAt).toBe(EPOCH + 1500);
  expect(sessions.get("acme/widgets", 42, "pr-body")).toEqual(done);
});

test("a second session of the same kind for an Item that has one running returns the one running", () => {
  const runner = fakeRunner(inFlight);
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore() });

  const first = sessions.start(start());
  const second = sessions.start(start());

  expect(second).toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42"]);
});

test("one Item runs both kinds at once, and each keeps its own record", () => {
  const runner = fakeRunner(inFlight);
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore() });

  const body = sessions.start(start());
  const resolve = sessions.start(start(42, "resolve-conflicts"));

  expect(resolve).not.toBe(body);
  expect([body.kind, resolve.kind]).toEqual(["pr-body", "resolve-conflicts"]);
  expect(runner.prompts).toEqual(["Update PR 42", "Resolve conflicts in PR 42"]);
  expect(sessions.get("acme/widgets", 42, "resolve-conflicts")).toBe(resolve);
  expect(sessions.list("acme/widgets", 42)).toEqual([body, resolve]);
  expect(sessions.list("acme/widgets", 43)).toEqual([]);
});

test("an Item is one Item whatever the repository's casing", () => {
  const runner = fakeRunner(inFlight);
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore() });

  const first = sessions.start({ ...start(), repo: "Acme/Widgets" });

  expect(sessions.start(start())).toBe(first);
  expect(sessions.get("acme/widgets", 42, "pr-body")).toBe(first);
  expect(sessions.list("ACME/widgets", 42)).toEqual([first]);
  expect(sessions.get("acme/widgets", 43, "pr-body")).toBeNull();
  expect(sessions.get("acme/widgets", 42, "resolve-conflicts")).toBeNull();
});

test("a runner that throws fails the session, and onFinish still runs", async () => {
  const runner = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-2" };
    throw new Error("claude exited with code 1");
  });
  const clock = fakeClock();
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock, store: trackedStore(), onFinish });

  sessions.start(start());
  clock.advance(250);
  const done = await next();

  expect(done.state).toBe("failed");
  expect(done.sessionId).toBe("sdk-2");
  expect(done.error).toBe("claude exited with code 1");
  expect(done.result).toBeNull();
  expect(done.finishedAt).toBe(EPOCH + 250);
});

test("a finished Item starts a fresh session, in its own working directory", async () => {
  const runner = fakeRunner(yields([{ type: "result", text: "Body updated." }]));
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore(), onFinish });

  const first = sessions.start(start());
  await next();
  const second = sessions.start(start());
  await next();

  expect(second).not.toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42", "Update PR 42"]);
  const dirs = runner.cwds;
  expect(dirs).toHaveLength(2);
  expect(dirs[0]).not.toBe(dirs[1]);
  expect(existsSync(dirs[0] ?? "")).toBe(true);
  expect(existsSync(dirs[1] ?? "")).toBe(true);
});

test("a finished session is still there after a restart, with its result, denials and id", async () => {
  const path = join(tempDir(), "forge-view.db");
  const first = openStore(path);
  first.track("acme/widgets");
  const runner = fakeRunner(
    yields([
      { type: "session-id", id: "sdk-9" },
      { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push" }, message: "auto mode blocked this" } },
      { type: "result", text: "Rewrote the body." },
    ]),
  );
  const { next, onFinish } = finishWatcher();
  const before = createAgentSessions({ runner, clock: fakeClock(), store: first, onFinish });
  before.start(start());
  await next();
  first.close();

  const second = openStore(path);
  const after = createAgentSessions({ runner, clock: fakeClock(), store: second });

  expect(after.get("acme/widgets", 42, "pr-body")).toMatchObject({
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    state: "done",
    sessionId: "sdk-9",
    result: "Rewrote the body.",
    error: null,
    startedAt: EPOCH,
    denials: [{ id: "t1", tool: "Bash", input: { command: "git push" }, message: "auto mode blocked this" }],
  });
  expect(runner.prompts).toHaveLength(1); // reloading a record never reruns it
  second.close();
});

test("a session for a repository outside the Allowlist is never written to disk", async () => {
  const store = trackedStore();
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner: fakeRunner(yields([])), clock: fakeClock(), store, onFinish });

  sessions.start({ repo: "other/thing", number: 7, kind: "pr-body", prompt: "Update PR 7" });
  const done = await next();

  expect(done.state).toBe("failed");
  expect(sessions.get("other/thing", 7, "pr-body")).toBeNull();
  expect(sessions.list("other/thing", 7)).toEqual([]);
  expect(store.agentSessions()).toEqual([]);
  store.close();
});

test("a record on disk with a shape this server never wrote is dropped, not a crash", () => {
  const path = join(tempDir(), "forge-view.db");
  const first = openStore(path);
  first.track("acme/widgets");
  const kept: AgentSession = {
    repo: "acme/widgets",
    number: 42,
    kind: "pr-body",
    state: "done",
    sessionId: "sdk-1",
    startedAt: EPOCH,
    finishedAt: EPOCH + 1000,
    result: "Rewrote the body.",
    error: null,
    activity: [],
    denials: [],
  };
  first.putAgentSession("acme/widgets", "acme/widgets:42:pr-body", kept);
  first.close();

  const raw = new Database(path);
  const insert = raw.query("INSERT INTO agent_session (key, repo, value) VALUES (?, ?, ?)");
  const records: Array<[string, unknown]> = [
    // Under this kind's own keys, a shape this app never wrote is dropped.
    ["acme/widgets:44:pr-body", { old: true }],
    ["acme/widgets:45:pr-body", null],
    ["acme/widgets:46:pr-body", { ...kept, kind: "pr-title" }],
    ["acme/widgets:47:pr-body", { ...kept, state: "queued" }],
    ["acme/widgets:43:pr-body", { repo: "acme/widgets", number: 43, kind: "pr-body" }],
    // A Thread's record shares the table: this scan names its own keys, so it leaves it be.
    [
      "thread:acme/widgets:42",
      { repo: "acme/widgets", number: 42, state: "idle", sessionId: null, messages: [], question: null, denials: [], error: null },
    ],
  ];
  for (const [key, record] of records) {
    insert.run(key, "acme/widgets", Bun.zstdCompressSync(JSON.stringify(record)));
  }
  raw.close();

  const store = openStore(path);
  const sessions = createAgentSessions({ runner: fakeRunner(yields([])), clock: fakeClock(), store });

  expect(sessions.get("acme/widgets", 42, "pr-body")).toMatchObject({ state: "done", result: "Rewrote the body." });
  expect(sessions.get("acme/widgets", 43, "pr-body")).toBeNull();
  // Dropped, so no further startup reads them again.
  expect(store.agentSessions().map((row) => row.value)).toMatchObject([{ result: "Rewrote the body." }, { state: "idle" }]);
  store.close();
});

test("stopping a run fails it with the owner's words and keeps its Activity, for both kinds", async () => {
  const clock = fakeClock();
  const runner = fakeRunner(async function* () {
    yield { type: "session-id", id: "sdk-1" };
    yield { type: "activity", entry: { kind: "text", text: "Reading the diff.", parent: null } };
    await new Promise<void>(() => {});
  });
  const { next, onFinish } = finishWatcher();
  const store = trackedStore();
  const sessions = createAgentSessions({ runner, clock, store, onFinish });

  sessions.start(start());
  sessions.start(start(42, "resolve-conflicts"));
  for (let i = 0; i < 100 && sessions.get("acme/widgets", 42, "pr-body")?.activity.length !== 1; i++) await new Promise((r) => setTimeout(r, 0));

  clock.advance(700);
  expect(sessions.stop("acme/widgets", 42, "pr-body")).toBe("stopped");
  expect(sessions.stop("acme/widgets", 42, "resolve-conflicts")).toBe("stopped");
  // Nothing is in flight any more, whatever the Item or the kind.
  expect(sessions.stop("acme/widgets", 42, "pr-body")).toBe("none");
  expect(sessions.stop("acme/widgets", 43, "pr-body")).toBe("none");

  const stopped = [await next(), await next()];
  for (const session of stopped) {
    expect(session.state).toBe("failed");
    expect(session.error).toBe("You stopped this run.");
    expect(session.result).toBeNull();
    expect(session.finishedAt).toBe(EPOCH + 700);
    // What it did before the stop is kept, and nothing it said after it was recorded.
    expect(session.activity).toEqual([{ kind: "text", text: "Reading the diff.", parent: null, at: EPOCH }]);
  }
  expect(store.agentSession("acme/widgets:42:pr-body")).toMatchObject({ state: "failed", error: "You stopped this run." });
  expect(store.agentSession("acme/widgets:42:resolve-conflicts")).toMatchObject({
    state: "failed",
    error: "You stopped this run.",
  });
});
