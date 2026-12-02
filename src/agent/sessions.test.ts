import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { AgentEvent, AgentRunner } from "./runner.ts";
import { createAgentSessions, type AgentSession } from "./sessions.ts";

// Every session creates a real temp working directory for the agent.
const cwds: string[] = [];
afterEach(() => {
  for (const cwd of cwds.splice(0)) rmSync(cwd, { recursive: true, force: true });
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
      cwds.push(options.cwd);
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

const start = (number = 42) => ({
  repo: "acme/widgets",
  number,
  kind: "pr-body" as const,
  prompt: `Update PR ${number}`,
});

test("a pr-body session records its SDK session id, result and Clock times", async () => {
  const clock = fakeClock();
  const runner = fakeRunner([
    { type: "session-id", id: "sdk-1" },
    { type: "result", text: "Rewrote the body." },
  ]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock, onFinish });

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
  expect(sessions.get("acme/widgets", 42)).toBe(done);
});

test("a second session for an Item that has one running returns the one running", () => {
  const runner = fakeRunner("in flight");
  const sessions = createAgentSessions({ runner, clock: fakeClock() });

  const first = sessions.start(start());
  const second = sessions.start(start());

  expect(second).toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42"]);
});

test("an Item is one Item whatever the repository's casing", () => {
  const runner = fakeRunner("in flight");
  const sessions = createAgentSessions({ runner, clock: fakeClock() });

  const first = sessions.start({ ...start(), repo: "Acme/Widgets" });

  expect(sessions.start(start())).toBe(first);
  expect(sessions.get("acme/widgets", 42)).toBe(first);
  expect(sessions.get("acme/widgets", 43)).toBeNull();
});

test("the run's denied actions are reported once, with the input the result adds", async () => {
  const runner = fakeRunner([
    { type: "denied", denial: { id: "toolu_1", tool: "Bash", input: {}, message: "Blocked by auto mode." } },
    { type: "denied", denial: { id: "toolu_1", tool: "Bash", input: { command: "git push" }, message: null } },
    { type: "denied", denial: { id: "toolu_2", tool: "Write", input: {}, message: "Denied by a rule." } },
    { type: "result", text: "Body updated." },
  ]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), onFinish });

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
  const sessions = createAgentSessions({ runner, clock, onFinish });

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
  const sessions = createAgentSessions({ runner, clock: fakeClock(), onFinish });

  sessions.start(start());
  const done = await next();

  expect(done.state).toBe("failed");
  expect(done.error).toBe("the run ended without a result");
});

test("a finished Item starts a fresh session, in its own working directory", async () => {
  const runner = fakeRunner([{ type: "result", text: "Body updated." }]);
  const { next, onFinish } = finishWatcher();
  const sessions = createAgentSessions({ runner, clock: fakeClock(), onFinish });

  const first = sessions.start(start());
  await next();
  const second = sessions.start(start());
  await next();

  expect(second).not.toBe(first);
  expect(runner.prompts).toEqual(["Update PR 42", "Update PR 42"]);
  expect(cwds).toHaveLength(2);
  expect(cwds[0]).not.toBe(cwds[1]);
  expect(existsSync(cwds[0] ?? "")).toBe(true);
  expect(existsSync(cwds[1] ?? "")).toBe(true);
});
