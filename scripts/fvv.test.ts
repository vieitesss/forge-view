import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The verify helper is reached from an agent tool shell, which defines no shell function and starts
// in whatever directory the work needs. `bun run fvv` is the entry point, like `bun run sandbox`.

const root = join(import.meta.dir, "..");

/** Runs `bun run fvv <args>` from `cwd`, returning its exit code and both streams. */
const runFvv = async (
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> => {
  const child = Bun.spawn([process.execPath, "run", "fvv", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out: `${out}${err}` };
};

test("bun run fvv reaches the helper and passes its arguments through", async () => {
  // No arguments prints the helper's usage and exits 2, so this run starts nothing.
  const bare = await runFvv(root, []);
  expect(bare.out).toContain("# Verification helper for Forge View");
  expect(bare.code).toBe(2);

  // An argument reaches the helper: `snap` with no file names the file it wants.
  const snap = await runFvv(join(root, "src"), ["snap"]);
  expect(snap.out).toContain("usage: fvv snap [--ansi] <file>");
});

test("a missing argument is a usage error, at the exit code the other ones use", async () => {
  // A drive reads the exit code alone, so a missing argument answers 2 like `--size` and an unknown
  // subcommand do; bash's own `${1:?}` answers 1, which reads as a failure of the thing it drives.
  const cases = [
    { args: ["snap"], usage: "usage: fvv snap [--ansi] <file>" },
    { args: ["wait"], usage: "usage: fvv wait <text> [seconds]" },
    // `keys` sends nothing with no key left, after its own flags too: a drive that reads the exit
    // code alone would take that for a key that landed.
    { args: ["keys"], usage: "usage: fvv keys [-l|-H] [--] <key>..." },
    { args: ["keys", "-l"], usage: "usage: fvv keys [-l|-H] [--] <key>..." },
    { args: ["keys", "-H", "--"], usage: "usage: fvv keys [-l|-H] [--] <key>..." },
  ];
  for (const { args, usage } of cases) {
    const { code, out } = await runFvv(root, args);
    expect(out).toContain(usage);
    expect(code).toBe(2);
  }
});

test("a command that drives the TUI names the session it is missing", async () => {
  // This test's own session name is up in no tmux server: tmux's own message says only that a server
  // is missing, and names neither the session the command asked for nor the way to start it.
  const session = `fvv-test-${process.pid}`;
  const { code, out } = await runFvv(root, ["snap", join(tmpdir(), `fvv-test-${process.pid}.txt`)], { FVV_SESSION: session });
  expect(out).toContain(`no TUI session ${session}`);
  expect(out).toContain("fvv start");
  expect(out).not.toContain("no server running on");
  expect(code).toBe(1);
});

test("the helper drives the TUI and nothing else", async () => {
  // The app has one front end, so the helper has one lane: the usage it prints is its contract.
  const { out } = await runFvv(root, []);
  expect(out).toContain("fvv start");
  expect(out).toContain("fvv selftest");
  expect(out).toContain("fvv cleanup");
});

test("doctor reads this checkout and runs to the end", async () => {
  // A doctor that dies on the way prints nothing past the checkout line, so this run catches it.
  const { out } = await runFvv(root, ["doctor"]);
  expect(out).toContain("checkout ");
  // Doctor runs to the end: the session and store lines are the last ones it prints.
  expect(out).toMatch(/no fvv TUI session|sandbox store tracks|no sandbox store yet/);
  expect(out).not.toMatch(/127\.0\.0\.1|api\/boot|sandbox pid/);
});
