// A rex CLI the tests drive by hand. Shared by the Implementation tests and the server's route
// tests, so neither reaches the owner's sessions.

import type { RexRunner } from "./rex.ts";

export interface FakeRex {
  runner: RexRunner;
  /** Every call, as the arguments after `rex`. */
  calls: string[][];
}

/**
 * A rex that answers each method in `answers` and refuses every other call, so a call a test did
 * not expect fails where it is made instead of passing unnoticed.
 */
export const fakeRex = (answers: Record<string, unknown>): FakeRex => {
  const calls: string[][] = [];
  const runner: RexRunner = async (args) => {
    calls.push(args);
    const answer = answers[args[2] ?? ""];
    return answer === undefined
      ? { ok: false, stdout: "", stderr: `unexpected call: ${args.join(" ")}` }
      : { ok: true, stdout: JSON.stringify(answer), stderr: "" };
  };
  return { runner, calls };
};

/** The methods a fake rex was asked for, in order. */
export const rexMethods = (calls: string[][]): (string | undefined)[] => calls.map((call) => call[2]);

/** The JSON one call carried, as the rex API takes it. */
export const rexPayload = (call: string[] | undefined): unknown => JSON.parse(call?.[3] ?? "null");
