// A stand-in for the Claude Agent SDK in the tests: each run yields what the test's script yields,
// and every run records what it was handed. Shared by the lifecycle, Agent Session and Thread tests,
// so one fake covers every kind of run this layer drives.

import { rmSync } from "node:fs";

import type { AgentEvent, AgentRunOptions, AgentRunner } from "./runner.ts";

/** What one run yields, given the prompt and what the caller told it. */
export type Script = (prompt: string, options: AgentRunOptions) => AsyncIterable<AgentEvent>;

export interface FakeRunner extends AgentRunner {
  /** Every prompt it was sent, oldest first. */
  prompts: string[];
  /** The session each of those prompts was told to continue; null for the ones that started one. */
  resumes: Array<string | null>;
  /** The working directory each run was handed, oldest first. */
  cwds: string[];
}

/** The working directories the runs below were handed, so a test file can remove them afterwards. */
const scratch: string[] = [];

/** Removes every working directory the fakes below handed out. A test file calls it in `afterEach`. */
export const removeScratch = (): void => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
};

/** A runner that plays the SDK: it runs `script`, and remembers what the run was told. */
export const fakeRunner = (script: Script): FakeRunner => {
  const prompts: string[] = [];
  const resumes: Array<string | null> = [];
  const cwds: string[] = [];
  return {
    prompts,
    resumes,
    cwds,
    run: (prompt, options) => {
      prompts.push(prompt);
      resumes.push(options.resume ?? null);
      cwds.push(options.cwd);
      scratch.push(options.cwd);
      return untilStopped(script(prompt, options), options.signal);
    },
  };
};

/**
 * The run's events, until the owner stops it: a stopped run yields nothing more, even when its
 * script is suspended on something that would never end by itself.
 */
async function* untilStopped(
  events: AsyncIterable<AgentEvent>,
  signal: AbortSignal | undefined,
): AsyncGenerator<AgentEvent> {
  if (signal === undefined) {
    yield* events;
    return;
  }
  let stop!: () => void;
  const stopped = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const iterator = events[Symbol.asyncIterator]();
    while (true) {
      const step = await Promise.race([iterator.next(), stopped]);
      if (step === null || step.done === true) return;
      yield step.value;
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** A run that yields `events` in order and then stops. */
export const yields =
  (events: AgentEvent[]): Script =>
  async function* () {
    for (const event of events) yield event;
  };

/** A run that never ends, as one waiting on the SDK does not. */
export const inFlight: Script = async function* () {
  await new Promise<void>(() => {});
};

/** Resolves once the run in flight has had its turn, so its record is on disk. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
