import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runTests } from "./test.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A test file outside the repository, so the suite itself never discovers it. */
const testFile = (body: string, name = "x.test.ts"): string => {
  const dir = mkdtempSync(join(tmpdir(), "fv-test-limit-"));
  scratch.push(dir);
  const file = join(dir, name);
  writeFileSync(file, `import { test } from "bun:test";\n${body}\n`);
  return file;
};

/** Drops a run's output: its fixtures fail on purpose. */
const quiet = (): void => {};

/** Variables this bun version treats as an agent run, hiding `(pass)` lines from the output. */
const AGENT_QUIET_VARS = ["CLAUDECODE", "AGENT", "REPL_ID"] as const;

/** Runs `body` without the variables that make bun hide `(pass)` lines. */
const withoutAgentQuiet = async (body: () => Promise<void>): Promise<void> => {
  const saved = AGENT_QUIET_VARS.map((key) => [key, process.env[key]] as const);
  for (const key of AGENT_QUIET_VARS) delete process.env[key];
  try {
    await body();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

/** Runs `body` with VERBOSE and the agent-quiet variables unset, so quiet-mode assertions hold whatever the caller exported. */
const withoutVerbose = (body: () => Promise<void>): Promise<void> =>
  withoutAgentQuiet(async () => {
    const saved = process.env.VERBOSE;
    delete process.env.VERBOSE;
    try {
      await body();
    } finally {
      if (saved === undefined) delete process.env.VERBOSE;
      else process.env.VERBOSE = saved;
    }
  });

/** Runs `body` as `withoutVerbose` does, with bun's colour forced on. */
const withColour = (body: () => Promise<void>): Promise<void> =>
  withoutVerbose(async () => {
    const savedForce = process.env.FORCE_COLOR;
    const savedNo = process.env.NO_COLOR;
    process.env.FORCE_COLOR = "1";
    delete process.env.NO_COLOR;
    try {
      await body();
    } finally {
      if (savedForce === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = savedForce;
      if (savedNo === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = savedNo;
    }
  });

test("a passing run prints only the counts bun reports at the end", async () => {
  let output = "";
  const file = testFile(`import { expect } from "bun:test";
test("passes", () => { expect(1).toBe(1); });`);
  await withoutVerbose(async () => {
    expect(
      await runTests([file], 30, (text) => {
        output += text;
      }),
    ).toBe(0);
  });
  expect(output).not.toContain("(pass)");
  expect(output).toContain(" 1 pass");
  expect(output).toContain(" 0 fail");
  expect(output).toMatch(/\d+ expect\(\) calls/);
  expect(output).toContain("Ran 1 test across 1 file.");
}, 15_000);

test("a passing run's counts survive colour", async () => {
  let output = "";
  await withColour(async () => {
    const file = testFile(`import { expect } from "bun:test";
test("passes", () => { expect(1).toBe(1); });`);
    expect(
      await runTests([file], 30, (text) => {
        output += text;
      }),
    ).toBe(0);
  });
  expect(output).toContain(" 1 pass");
  expect(output).toContain(" 0 fail");
  expect(output).toMatch(/\d+ expect\(\) calls/);
  expect(output).toContain("Ran 1 test across 1 file.");
}, 15_000);

test("a run that loops forever is killed at the limit and exits 124", async () => {
  const started = Date.now();
  const code = await runTests(
    [testFile('test("spins", () => { for (;;) {} });')],
    2,
    quiet,
  );
  expect(code).toBe(124);
  expect(Date.now() - started).toBeLessThan(10_000);
}, 15_000);

test("the run inherits no GIT_* variable from the caller", async () => {
  // The pre-commit hook hands its child the repository it is committing: GIT_DIR (a linked
  // worktree's gitdir), an absolute GIT_INDEX_FILE, GIT_AUTHOR_*. A fixture's `git` then acts on
  // the real checkout; this run must not carry them.
  const probes = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_CONFIG_PARAMETERS", "GIT_AUTHOR_NAME", "GIT_PREFIX"];
  const saved = probes.map((key) => [key, process.env[key]] as const);
  for (const key of probes) process.env[key] = "/scratch";
  try {
    const file = testFile(`test("clean env", () => {
      const leaked = Object.keys(process.env).filter((key) => key.startsWith("GIT_"));
      if (leaked.length > 0) throw new Error(\`inherited \${leaked.join(", ")}\`);
    });`);
    expect(await runTests([file], 30, quiet)).toBe(0);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}, 15_000);

test("a run that finishes keeps bun test's own exit code", async () => {
  expect(
    await runTests([testFile('test("passes", () => {});')], 30, quiet),
  ).toBe(0);
  expect(
    await runTests(
      [testFile('test("fails", () => { throw new Error("no"); });')],
      30,
      quiet,
    ),
  ).toBe(1);
}, 15_000);

test("a failed run ends by naming each failing test and each error between tests", async () => {
  let output = "";
  const code = await runTests(
    [
      testFile('test("fails", () => { throw new Error("no"); });\ntest("passes", () => {});'),
      testFile('import "./missing";', "y.test.ts"),
    ],
    30,
    (text) => {
      output += text;
    },
  );
  expect(code).toBe(1);
  const closing = output.slice(output.lastIndexOf("test: bun test exited"));
  expect(closing).toStartWith("test: bun test exited 1. Failures:\n");
  expect(closing).toContain("  (fail) fails");
  expect(closing).toContain("  (unhandled) error: Cannot find module './missing'");
  expect(closing).not.toContain("passes");
}, 15_000);

test("a coloured failed run names the same failures as a plain one", async () => {
  // A timeout prints no `error:` line, so only its `✗` line marks the first file as failed.
  const timesOut = testFile(
    `import { describe } from "bun:test";
describe("outer", () => { test("times out", async () => { await new Promise(() => {}); }, 10); });`,
    "a.test.ts",
  );
  const throws = testFile(
    `import { describe } from "bun:test";
test("✗ throws", () => { throw new Error("no"); });
test("passes", () => {});
describe("outer", () => { test("passes nested", () => {}); });`,
    "b.test.ts",
  );
  const unhandled = testFile('import "./missing";', "y.test.ts");
  let output = "";
  await withColour(async () => {
    expect(
      await runTests([timesOut, throws, unhandled], 30, (text) => {
        output += text;
      }),
    ).toBe(1);
  });
  expect(output).toContain("\x1b[31m✗\x1b[0m");
  expect(output).not.toContain("\x1b[32m✓\x1b[0m");
  expect(output).toContain("a.test.ts:");
  expect(output).toContain("this test timed out after 10ms.");
  const closing = output.slice(output.lastIndexOf("test: bun test exited"));
  expect(closing.replace(/ \[[\d.]+ms\]/g, "").replace(/ from '.*'/, "")).toBe(
    "test: bun test exited 1. Failures:\n" +
      "  (fail) outer > times out\n" +
      "  (fail) ✗ throws\n" +
      "  (unhandled) error: Cannot find module './missing'\n",
  );
}, 15_000);

test("a passing test that prints ✗ in a coloured run is not reported as failed", async () => {
  const failing = testFile('test("fails", () => { throw new Error("no"); });', "a.test.ts");
  const printing = testFile(
    `test("prints crosses", () => {
      console.log("✗ plain");
      console.log("\\x1b[31m✗\\x1b[0m red");
      console.error("✗");
      console.error("✗ on stderr");
    });`,
    "b.test.ts",
  );
  let output = "";
  await withColour(async () => {
    expect(
      await runTests([failing, printing], 30, (text) => {
        output += text;
      }),
    ).toBe(1);
  });
  expect(output).not.toContain("b.test.ts:");
  const closing = output.slice(output.lastIndexOf("test: bun test exited"));
  expect(closing).toMatch(/^test: bun test exited 1\. Failures:\n {2}\(fail\) fails[^\n]*\n$/);
}, 15_000);

test("a failed run prints each failing file without its passed tests, and the counts", async () => {
  let output = "";
  const failing = testFile(
    'test("fails", () => { throw new Error("no"); });\ntest("passes in the failing file", () => {});',
    "a.test.ts",
  );
  const unhandled = testFile('import "./missing";', "y.test.ts");
  const passing = testFile('test("passes elsewhere", () => {});', "b.test.ts");
  await withoutVerbose(async () => {
    expect(
      await runTests([failing, unhandled, passing], 30, (text) => {
        output += text;
      }),
    ).toBe(1);
  });
  expect(output).toContain("a.test.ts:");
  expect(output).toContain("(fail) fails");
  expect(output).not.toContain("(pass)");
  expect(output).toContain("y.test.ts:");
  expect(output).toContain("# Unhandled error between tests");
  expect(output).toContain("Cannot find module './missing'");
  expect(output).not.toContain("b.test.ts:");
  expect(output).not.toContain("passes elsewhere");
  expect(output).toContain(" 2 pass");
  expect(output).toContain(" 2 fail");
  expect(output).toContain("Ran 4 tests across 3 files.");
  expect(output).toContain("test: bun test exited 1. Failures:");
}, 15_000);

test("VERBOSE=1 prints the full output", async () => {
  let output = "";
  const saved = process.env.VERBOSE;
  process.env.VERBOSE = "1";
  try {
    await withoutAgentQuiet(async () => {
      expect(
        await runTests([testFile('test("passes", () => {});')], 30, (text) => {
          output += text;
        }),
      ).toBe(0);
    });
  } finally {
    if (saved === undefined) delete process.env.VERBOSE;
    else process.env.VERBOSE = saved;
  }
  expect(output).toContain("(pass) passes");
  expect(output).toContain("bun test v");
  expect(output).toContain(" 1 pass");
}, 15_000);

test("a failed run with no failing file block prints the raw output", async () => {
  let output = "";
  const dir = mkdtempSync(join(tmpdir(), "fv-test-limit-"));
  scratch.push(dir);
  const missing = join(dir, "missing.test.ts");
  await withoutVerbose(async () => {
    expect(
      await runTests([missing], 30, (text) => {
        output += text;
      }),
    ).toBe(1);
  });
  expect(output).toContain("bun test v");
  expect(output).toContain("Test filter");
  expect(output).toContain("had no matches");
}, 15_000);

test("the quiet-mode tests hold whatever VERBOSE the caller set", async () => {
  let output = "";
  const saved = process.env.VERBOSE;
  process.env.VERBOSE = "1";
  let code = -1;
  try {
    code = await runTests(
      [
        join(import.meta.dir, "test.test.ts"),
        "--test-name-pattern",
        "a passing run prints only the counts bun reports at the end",
      ],
      30,
      (text) => {
        output += text;
      },
    );
  } finally {
    if (saved === undefined) delete process.env.VERBOSE;
    else process.env.VERBOSE = saved;
  }
  expect(code).toBe(0);
  expect(output).toContain(" 1 pass");
}, 30_000);

/** A suite that has started and waits for the test to end it. */
type StartedSuite = { run: string; pid: number; finish: () => void };

/**
 * Runs of the wrapper as processes of their own, over a suite whose one test reports here when it
 * starts and passes when told to finish. The tests await those reports, never a delay.
 */
const processRuns = (): {
  /** Starts a run called `run`; `call` is the expression its process exits with. */
  start: (run: string, call: string, args?: string[]) => Bun.Subprocess<"ignore", "ignore", "pipe">;
  /** The next suite to start, in the order they do. */
  started: () => Promise<StartedSuite>;
  /** The most suites that have waited here at the same time. */
  mostAtOnce: () => number;
  stop: () => void;
} => {
  let waiting = 0;
  let most = 0;
  let server!: Bun.Server<undefined>;
  const suites = new ReadableStream<StartedSuite>({
    start: (controller) => {
      server = Bun.serve({
        port: 0,
        idleTimeout: 0,
        fetch: async (request) => {
          const { promise, resolve } = Promise.withResolvers<void>();
          controller.enqueue({ ...((await request.json()) as { run: string; pid: number }), finish: resolve });
          most = Math.max(most, ++waiting);
          await promise;
          waiting--;
          return new Response();
        },
      });
    },
  }).getReader();
  const children: Bun.Subprocess[] = [];
  const file = testFile(`test("waits", async () => {
    await fetch(process.env.SUITE_URL, {
      method: "POST",
      body: JSON.stringify({ run: process.env.SUITE_RUN, pid: process.pid }),
    });
  }, 60_000);`);
  const dir = dirname(file);
  return {
    start: (run, call, args = []) => {
      const script = join(dir, `${run}.ts`);
      writeFileSync(
        script,
        `import * as wrapper from ${JSON.stringify(join(import.meta.dir, "test.ts"))};\n` +
          `const args = process.argv.slice(2);\nprocess.exit(await wrapper.${call});\n`,
      );
      const child = Bun.spawn([process.execPath, script, ...args], {
        cwd: dir,
        env: { ...process.env, SUITE_URL: server.url.href, SUITE_RUN: run },
        stdio: ["ignore", "ignore", "pipe"],
      });
      children.push(child);
      return child;
    },
    started: async () => {
      const { value } = await suites.read();
      if (value === undefined) throw new Error("no suite started");
      return value;
    },
    mostAtOnce: () => most,
    stop: () => {
      for (const child of children) child.kill("SIGKILL");
      // Ends the request of a suite whose wrapper is gone, which ends the suite.
      void server.stop(true);
    },
  };
};

/** Whether the process `pid` is still there. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const)("%s stops the suite before the wrapper exits %d", async (signal, code) => {
  const runs = processRuns();
  try {
    const wrapper = runs.start("stopped", "runTests(args)");
    const suite = await runs.started();
    wrapper.kill(signal);
    await wrapper.exited;
    expect(alive(suite.pid)).toBe(false);
    expect(wrapper.exitCode).toBe(code);
  } finally {
    runs.stop();
  }
}, 15_000);

/** The call a queued run of the tests below makes, on a lock of their own beside its script. */
const queued = (limitSeconds: number): string =>
  `runQueued(args, ${limitSeconds}, import.meta.dir + "/gate.lock")`;

/** What a run writes to stderr from here to its end, or to the end of a line it has started. */
const readStderr = async (run: Bun.Subprocess<"ignore", "ignore", "pipe">, to: "line" | "end"): Promise<string> => {
  const reader = run.stderr.getReader();
  let output = "";
  while (to === "end" || !output.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    output += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return output;
};

test("a full run waits for the one before it, and the wait uses none of its limit", async () => {
  const runs = processRuns();
  try {
    const limit = 3;
    const first = runs.start("first", queued(60));
    const firstSuite = await runs.started();
    const second = runs.start("second", queued(limit));
    expect(await readStderr(second, "line")).toContain(`waiting for the full run of process ${first.pid} in `);

    // A run of a named file starts beside the holder. Left stuck, its kill marks `limit` seconds of waiting.
    const named = runs.start("named", queued(limit), ["x.test.ts"]);
    expect((await runs.started()).run).toBe("named");
    expect(await named.exited).toBe(124);

    firstSuite.finish();
    expect(await first.exited).toBe(0);
    const secondSuite = await runs.started();
    expect(secondSuite.run).toBe("second");
    secondSuite.finish();
    expect(await second.exited).toBe(0);
    expect(await readStderr(second, "end")).not.toContain("waiting");
  } finally {
    runs.stop();
  }
}, 30_000);

test("a killed holder frees the lock for one waiter only", async () => {
  const runs = processRuns();
  try {
    const killed = runs.start("killed", queued(60));
    const killedSuite = await runs.started();
    const waiters = new Map(["a", "b"].map((name) => [name, runs.start(name, queued(60))]));
    for (const waiter of waiters.values()) expect(await readStderr(waiter, "line")).toContain(`waiting for the full run of process ${killed.pid} in `);

    killed.kill("SIGKILL");
    killedSuite.finish();
    let suite = await runs.started();
    // A third run finds the lock held by the waiter that took it over.
    const late = runs.start("late", queued(60));
    expect(await readStderr(late, "line")).toContain(`waiting for the full run of process ${waiters.get(suite.run)?.pid} in `);

    const order = [suite.run];
    while (order.length < 3) {
      suite.finish();
      suite = await runs.started();
      order.push(suite.run);
    }
    suite.finish();
    expect(runs.mostAtOnce()).toBe(1);
    expect(order.sort()).toEqual(["a", "b", "late"]);
    expect(await Promise.all([...waiters.values(), late].map((run) => run.exited))).toEqual([0, 0, 0]);
  } finally {
    runs.stop();
  }
}, 30_000);
