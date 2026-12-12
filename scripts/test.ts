/**
 * `bun test` with a wall-clock limit. bun's per-test timeout cannot stop a synchronous loop, and a
 * hung run once held a Build for 81 minutes with nothing on screen. This kills the run at the limit
 * and says so. Arguments pass through to `bun test`.
 */

/** The whole suite runs in about 10 seconds; a run past this limit is stuck, not slow. */
export const LIMIT_SECONDS = 120;

/** Runs `bun test` with `args`, killing it after `limitSeconds`. Resolves to the exit code. */
export const runTests = async (
  args: string[],
  limitSeconds = LIMIT_SECONDS,
  // The suite's own test of this wrapper runs fixtures that fail on purpose; their output would
  // read as a failure in the gate's log.
  output: "inherit" | "ignore" = "inherit",
): Promise<number> => {
  const child = Bun.spawn([process.execPath, "test", ...args], {
    stdio: ["inherit", output, output],
    timeout: limitSeconds * 1000,
    killSignal: "SIGKILL",
  });
  const code = await child.exited;
  if (child.signalCode === "SIGKILL") {
    if (output === "inherit")
      console.error(
        `test: bun test ran past ${limitSeconds}s and was killed. A test or the code it runs loops forever; ` +
          "run the files one by one to find it.",
      );
    return 124;
  }
  return code;
};

if (import.meta.main) process.exit(await runTests(process.argv.slice(2)));
