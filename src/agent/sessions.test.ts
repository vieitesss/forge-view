import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import { openStore, type Store } from "../store/index.ts";
import type { AgentEvent, AgentRunner } from "./runner.ts";
import { createAgentSessions, type AgentSession } from "./sessions.ts";

// Every session creates a real temp working directory for the agent, and the store tests use a
// real file so "on disk" means on disk.
const scratch: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-sessions-"));
  scratch.push(dir);
  return dir;
};const fileStore = (): Store => openStore(join(tempDir(), "forge-view.db"));
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface FakeRunner extends AgentRunner {
  prompts: string[];
}

/** A runner that yields `events`, or never yields for a run the test leaves in flight. */
const fakeRunner = (events: AgentEvent[] | "in flight"): FakeRunner => {
  const prompts: string[] = [];
  return {
    prompts,
    run: (prompt, options) => {
      prompts.push(prompt);
      scratch.push(options.cwd);
      return events === "in flight"
        ? (async function* () {
            await new Promise<void>(() => {});
          })()
        : (async function* () {
            for (const event of events) yield event;
          })();
    },
  };
};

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

/** Resolves once the run in flight has had its turn, so its record is on disk. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const start = (number = 42, kind: "pr-body" | "resolve-conflicts" = "pr-body") => ({
  repo: "acme/widgets",
  number,
  kind,
  prompt: kind === "pr-body" ? `Update PR ${number}` : `Resolve conflicts in PR ${number}`,
});

test("a pr-body session records its SDK session id, result and Clock times", async () => {
  const clock = fakeClock();
  const runner = fakeRunner([
    { type: "session-id", id: "sdk-1" },
    { type: "result", text: "Rewrote the body." },
  ]);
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
  const runner = fakeRunner("in flight");
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore() });

  const first = sessions.start(start());
  const second = sessions.start(start());

  expect(second).toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42"]);
});

test("one Item runs both kinds at once, and each keeps its own record", () => {
  const runner = fakeRunner("in flight");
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
  const runner = fakeRunner("in flight");
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore() });

  const first = sessions.start({ ...start(), repo: "Acme/Widgets" });

  expect(sessions.start(start())).toBe(first);
  expect(sessions.get("acme/widgets", 42, "pr-body")).toBe(first);
  expect(sessions.list("ACME/widgets", 42)).toEqual([first]);
  expect(sessions.get("acme/widgets", 43, "pr-body")).toBeNull();
  expect(sessions.get("acme/widgets", 42, "resolve-conflicts")).toBeNull();
});

test("the run's denied actions are reported once, with the input the result adds", async () => {
  const runner = fakeRunner([
    { type: "denied", denial: { id: "toolu_1", tool: "Bash", input: {}, message: "Blocked by auto mode." } },
    { type: "denied", denial: { id: "toolu_1", tool: "Bash", input: { command: "git push" }, message: null } },
    { type: "denied", denial: { id: "toolu_2", tool: "Write", input: {}, message: "Denied by a rule." } },
    { type: "result", text: "Body updated." },
  ]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore(), onFinish });

  sessions.start(start());
  const done = await next();

  expect(done.denials).toEqual([
    { id: "toolu_1", tool: "Bash", input: { command: "git push" }, message: "Blocked by auto mode." },
    { id: "toolu_2", tool: "Write", input: {}, message: "Denied by a rule." },
  ]);
});

test("a runner that throws fails the session, and onFinish still runs", async () => {
  const runner: AgentRunner = {
    run: () =>
      (async function* () {
        yield { type: "session-id", id: "sdk-2" } satisfies AgentEvent;
        throw new Error("claude exited with code 1");
      })(),
  };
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

test("a run that ends without a result fails the session", async () => {
  const runner = fakeRunner([{ type: "session-id", id: "sdk-3" }]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore(), onFinish });

  sessions.start(start());
  const done = await next();

  expect(done.state).toBe("failed");
  expect(done.error).toBe("the run ended without a result");
});

test("a finished Item starts a fresh session, in its own working directory", async () => {
  const runner = fakeRunner([{ type: "result", text: "Body updated." }]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store: trackedStore(), onFinish });

  const first = sessions.start(start());
  await next();
  const second = sessions.start(start());
  await next();

  expect(second).not.toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42", "Update PR 42"]);
  const dirs = scratch.slice(1); // the first entry is the store's directory
  expect(dirs).toHaveLength(2);
  expect(dirs[0]).not.toBe(dirs[1]);
  expect(existsSync(dirs[0] ?? "")).toBe(true);
  expect(existsSync(dirs[1] ?? "")).toBe(true);
});

test("a finished session is still there after a restart, with its result, denials and id", async () => {
  const path = join(tempDir(), "forge-view.db");
  const first = openStore(path);
  first.track("acme/widgets");
  const runner = fakeRunner([
    { type: "session-id", id: "sdk-9" },
    { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push" }, message: "auto mode blocked this" } },
    { type: "result", text: "Rewrote the body." },
  ]);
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

test("a session still running at startup is marked failed, saved that way, and never rerun", async () => {
  const path = join(tempDir(), "forge-view.db");
  const first = openStore(path);
  first.track("acme/widgets");
  const inFlight = fakeRunner("in flight");
  createAgentSessions({ runner: inFlight, clock: fakeClock(), store: first }).start(start());
  await settle();
  first.close();

  const clock = fakeClock(EPOCH + 9000);
  const runner = fakeRunner([]);
  const store = openStore(path);
  const after = createAgentSessions({ runner, clock, store });
  const stopped = after.get("acme/widgets", 42, "pr-body");

  expect(stopped).toMatchObject({
    state: "failed",
    error: "the server stopped while this run was going",
    result: null,
    finishedAt: EPOCH + 9000,
  });
  expect(runner.prompts).toEqual([]);
  // Saved as failed, so a further startup does not read it as running again.
  expect(store.agentSessions<AgentSession>()).toMatchObject([{ state: "failed", finishedAt: EPOCH + 9000 }]);
  store.close();
});

test("dismiss forgets a finished session in memory and on disk, and refuses a running one", async () => {
  const store = trackedStore();
  const finishedRunner = fakeRunner([{ type: "result", text: "Rewrote the body." }]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner: finishedRunner, clock: fakeClock(), store, onFinish });

  sessions.start(start());
  await next();
  expect(store.agentSessions()).toHaveLength(1);

  expect(sessions.dismiss("Acme/Widgets", 42, "pr-body")).toBe("dismissed");
  expect(sessions.get("acme/widgets", 42, "pr-body")).toBeNull();
  expect(store.agentSessions()).toEqual([]);
  expect(sessions.dismiss("acme/widgets", 42, "pr-body")).toBe("none");

  const running = createAgentSessions({ runner: fakeRunner("in flight"), clock: fakeClock(), store });
  running.start(start(43, "resolve-conflicts"));
  await settle();
  expect(running.dismiss("acme/widgets", 43, "resolve-conflicts")).toBe("running");
  expect(running.get("acme/widgets", 43, "resolve-conflicts")?.state).toBe("running");
  expect(store.agentSessions()).toHaveLength(1);
  store.close();
});

test("a session for a repository outside the Allowlist is never written to disk", async () => {
  const store = trackedStore();
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner: fakeRunner([]), clock: fakeClock(), store, onFinish });

  sessions.start({ repo: "other/thing", number: 7, kind: "pr-body", prompt: "Update PR 7" });
  const done = await next();

  expect(done.state).toBe("failed");
  expect(sessions.get("other/thing", 7, "pr-body")).toBeNull();
  expect(sessions.list("other/thing", 7)).toEqual([]);
  expect(store.agentSessions()).toEqual([]);
  store.close();
});

test("a run dismissed while its cleanup fails never writes the session back", async () => {
  const store = trackedStore();
  let releaseCleanup!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  const runner: AgentRunner = {
    run: () =>
      (async function* () {
        try {
          yield { type: "session-id", id: "sdk-1" } satisfies AgentEvent;
          yield { type: "result", text: "Rewrote the body." } satisfies AgentEvent;
        } finally {
          await cleanup;
          throw new Error("cleanup failed");
        }
      })(),
  };
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), store, onFinish });

  sessions.start(start());
  await settle();
  // The result is in, and the run is still inside the generator's cleanup.
  expect(sessions.dismiss("acme/widgets", 42, "pr-body")).toBe("dismissed");
  expect(store.agentSessions()).toEqual([]);

  releaseCleanup();
  await next();

  expect(store.agentSessions()).toEqual([]);
  expect(sessions.get("acme/widgets", 42, "pr-body")).toBeNull();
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
  const sessions = createAgentSessions({ runner: fakeRunner([]), clock: fakeClock(), store });

  expect(sessions.get("acme/widgets", 42, "pr-body")).toMatchObject({ state: "done", result: "Rewrote the body." });
  expect(sessions.get("acme/widgets", 43, "pr-body")).toBeNull();
  // Dropped, so no further startup reads them again.
  expect(store.agentSessions()).toMatchObject([{ result: "Rewrote the body." }, { state: "idle" }]);
  store.close();
});
