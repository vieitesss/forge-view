import { expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";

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

const helper = join(root, ".claude/skills/verify-forge-view/bin/fvv");
const fvvSession = `fvvst-${process.pid}`;

/**
 * A throwaway git checkout, run through the helper script itself: a temp checkout has no
 * `package.json`, so `bun run fvv` cannot reach the helper there. `tmux` is stubbed, so nothing real
 * is started; it logs its argv and reports no session, which is what `fvv start` reads.
 */
const fakeCheckout = async (opts: { worktree?: boolean } = {}) => {
  const main = realpathSync(await mkdtemp(join(tmpdir(), "fvv-checkout-")));
  // `runTests` hands the suite no `GIT_*` (scripts/test.ts), so the repository a pre-commit hook
  // commits reaches neither this fixture nor git; the toplevel check below says which one it acted on.
  const git = (args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: main, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  git(["init", "-q"]);
  if (git(["rev-parse", "--show-toplevel"]) !== main) throw new Error("fixture git left the throwaway checkout");
  git(["-c", "user.email=fvv@test", "-c", "user.name=fvv", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "checkout"]);
  const dir = opts.worktree ? join(main, "wt") : main;
  if (opts.worktree) git(["worktree", "add", "-q", "--detach", dir]);

  const bin = join(main, "bin");
  const tmxLog = join(main, "tmux.log");
  // The sessions the stubbed tmux has up: `new-session` adds one, `kill-session` drops it, so a run
  // sees what its own commands left behind. A test seeds it to model a session someone else started.
  const upFile = join(main, "tmux.up");
  const up = JSON.stringify(upFile);
  await mkdir(bin, { recursive: true });
  await writeFile(upFile, "");
  await writeFile(
    join(bin, "tmux"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(tmxLog)}\n` +
      `if [ "$1" = "-V" ]; then echo "tmux 3.4"; exit 0; fi\n` +
      `shift 2\n` +
      // fvv targets a session by its exact name (`-t =name:`); `new-session` names one in `-s name`.
      `name() { printf '%s\\n' "$*" | sed -n 's/.*-t =\\([A-Za-z0-9_-]*\\):$/\\1/p'; }\n` +
      `case "$1" in\n` +
      `  has-session) [ -n "$(grep -x "$(name "$@")" ${up})" ] ;;\n` +
      `  new-session) printf '%s\\n' "$*" | sed -n 's/.*-s \\([A-Za-z0-9_-]*\\).*/\\1/p' >> ${up} ;;\n` +
      `  kill-session) grep -vx "$(name "$@")" ${up} > ${up}.new; mv ${up}.new ${up} ;;\n` +
      `  list-sessions) cat ${up} ;;\n` +
      `  capture-pane) echo "Home  ? help" ;;\n` +
      `esac\n`,
    { mode: 0o755 },
  );

  /** Adds an executable stub named `name` to the checkout's PATH. */
  const stub = (name: string, body: string) => writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  const run = async (args: string[], env: Record<string, string> = {}) => {
    const child = Bun.spawn(["bash", helper, ...args], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const launched = (await Bun.file(tmxLog).exists()) ? await Bun.file(tmxLog).text() : "";
    return { code: await child.exited, out: `${out}${err}`, launched };
  };

  /** The sessions the stubbed tmux has up, in the order the runs left them. */
  const sessionsUp = async () => (await Bun.file(upFile).text()).split("\n").filter(Boolean);

  /**
   * A PATH with `missing` left out: the checkout's own stubs first, then a link to each name in
   * `tools`, so the one command under test is the only one a run cannot find.
   */
  const pathWithout = async (missing: string, tools: string[]) => {
    const spare = join(main, `no-${missing}`);
    await mkdir(spare, { recursive: true });
    for (const name of tools) {
      const real = Bun.which(name);
      if (!real) throw new Error(`fixture: no ${name} on PATH to link`);
      await symlink(real, join(spare, name));
    }
    return `${bin}:${spare}`;
  };

  return { dir, main, run, stub, upFile, sessionsUp, pathWithout };
};

/**
 * A worktree selftest can run to the end in: `node_modules` for doctor, a store in the main checkout
 * for the copy, and `gh` and `sqlite3` stubs, so no step reaches the network or a real store.
 */
const selftestCheckout = async () => {
  const fixture = await fakeCheckout({ worktree: true });
  await mkdir(join(fixture.dir, "node_modules"), { recursive: true });
  await mkdir(join(fixture.main, ".sandbox"), { recursive: true });
  await writeFile(join(fixture.main, ".sandbox", "forge-view.db"), "");
  await fixture.stub("gh", "exit 0");
  await fixture.stub("sqlite3", "exit 0");
  return fixture;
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

test("start --store-of points a second TUI at another session's store", async () => {
  // A Review that drives two TUIs on one store needs the second one to open the first one's store:
  // the store stays what it is (no recreate), and its own session draws it.
  const { dir, run } = await fakeCheckout();
  const store = join(dir, ".verify", "stores", "fvv-tui.db");
  await mkdir(join(dir, ".verify", "stores"), { recursive: true });
  await writeFile(store, "first session's rows");

  const { code, out, launched } = await run(["start", "--store-of", "fvv-tui"], { FVV_SESSION: fvvSession });
  expect(code).toBe(0);
  expect(out).toContain(`store of session fvv-tui: ${store}`);
  // The launched command opens that store directly, not the sandbox store `bun run sandbox` would.
  expect(launched).toContain(`export FORGE_VIEW_DB=${store} && bun src/main.ts`);
  expect(launched).not.toContain("bun run sandbox");
  expect(launched).toContain(`new-session -d -s ${fvvSession}`);
  // A shared store is not a fresh one: its rows survive the start.
  expect(await Bun.file(store).text()).toBe("first session's rows");
});

test("start --store-of refuses a store it cannot share", async () => {
  const { dir, run } = await fakeCheckout();
  const store = join(dir, ".verify", "stores", "fvv-tui.db");
  await mkdir(join(dir, ".verify", "stores"), { recursive: true });

  // No store yet: name the session, the file, and the way to make it, instead of starting a TUI on
  // a store that is not there.
  const missing = await run(["start", "--store-of", "fvv-tui"]);
  expect(missing.code).toBe(1);
  expect(missing.out).toContain(`no store for session fvv-tui yet (${store})`);
  expect(missing.out).toContain("FVV_SESSION=fvv-tui");
  expect(missing.launched).not.toContain("new-session");

  const bad = await run(["start", "--store-of", "a.b"]);
  expect(bad.code).toBe(2);
  expect(bad.out).toContain("may hold only letters, digits, _ and -");

  // --fresh makes a store and --store-of points at one: a run holds one of them.
  const both = await run(["start", "--fresh", "--store-of", "fvv-tui"]);
  expect(both.code).toBe(2);
  expect(both.out).toContain("--fresh");

  // Tracking belongs to the sandbox store; another session's store takes none.
  await writeFile(store, "");
  const tracked = await run(["start", "--store-of", "fvv-tui", "prefapp/daggerverse"]);
  expect(tracked.code).toBe(2);
  expect(tracked.out).toContain("takes no owner/name");
  expect(tracked.launched).not.toContain("new-session");
});

test("start refuses a flag whose value is missing", async () => {
  // A missing value is a usage error like the other ones here: exit 2 and a line naming what the flag
  // takes. bash's own `${2:?}` answered 1, and an empty `--store-of=` fell through to the sandbox
  // store, so a drive read either one as a TUI it had pointed at the session it named.
  const { run } = await fakeCheckout();
  const cases = [
    { args: ["start", "--store-of"], usage: "--store-of takes a session name" },
    { args: ["start", "--store-of="], usage: "--store-of takes a session name" },
    { args: ["start", "--size"], usage: "--size takes COLSxROWS" },
  ];
  for (const { args, usage } of cases) {
    const { code, out, launched } = await run(args, { FVV_SESSION: fvvSession });
    expect(out).toContain(usage);
    expect(code).toBe(2);
    expect(launched).not.toContain("new-session");
  }
});

test("start refuses the next flag as a flag's value", async () => {
  // `--store-of` took whatever followed it, so `--store-of --fresh` asked for a session named
  // `--fresh` and answered 1 ("no store for session --fresh yet") instead of naming the value it
  // wanted and answering 2 like the other usage errors.
  const { run } = await fakeCheckout();
  const cases = [
    { args: ["start", "--store-of", "--fresh"], usage: "--store-of takes a session name" },
    { args: ["start", "--store-of", "--size", "170x40"], usage: "--store-of takes a session name" },
    { args: ["start", "--size", "--fresh"], usage: "--size takes COLSxROWS" },
  ];
  for (const { args, usage } of cases) {
    const { code, out, launched } = await run(args, { FVV_SESSION: fvvSession });
    expect(out).toContain(usage);
    expect(code).toBe(2);
    expect(launched).not.toContain("new-session");
  }
});

/**
 * The bound for the tests below that drive a selftest end to end, in one fixture or in a worktree of
 * one. Each spawns ~20 processes, and the ones that reach its verdict also pay the two `tui stop`
 * pauses inside fvv: ~1.5-2.7 s here, 3 s with four suites sharing the machine. bun's 5 s default
 * timed out a machine half as fast again, with the output stopping after `PASS  tui`; the work is
 * real and bounded (fvv ends a stuck selftest at 180 s), so the bound is 10x the measurement rather
 * than the default.
 */
const selftestBound = 30_000;

test("a selftest step that dies still prints its FAIL line", async () => {
  // A step that dies under `set -e` (a bare `ensure_store` whose copy fails) used to end the run
  // with exit 1 and no FAIL line: the drive read that as a broken helper, not as a failed step.
  const { dir, main, run, stub } = await fakeCheckout({ worktree: true });
  await mkdir(join(dir, "node_modules"), { recursive: true });
  // The main checkout holds the store a worktree copies; the copy itself fails, which is a step that
  // dies instead of a step that prints FAIL.
  await mkdir(join(main, ".sandbox"), { recursive: true });
  await writeFile(join(main, ".sandbox", "forge-view.db"), "");
  await stub("gh", "exit 0");
  await stub("sqlite3", 'echo "Error: disk I/O error" >&2; exit 1');

  const { code, out } = await run(["selftest"]);
  expect(code).toBe(1);
  expect(out).toContain("PASS  doctor");
  expect(out).toContain("selftest: FAIL, tui start");
  expect(out).toContain("exit 1");
}, selftestBound);

test("a selftest whose TUI never starts prints its own FAIL line", async () => {
  // The step ends in a `tui snap` and, before the session was up, a `tui wait`: both ask
  // `need_session`, whose `exit 1` ended the whole run, so the FAIL line never printed and the drive
  // read the teardown trap's message instead.
  const { run, stub } = await selftestCheckout();
  // tmux that starts the session and then knows nothing of it: a TUI that never came up.
  await stub(
    "tmux",
    `if [ "$1" = "-V" ]; then echo "tmux 3.4"; exit 0; fi\n` +
      `case "$*" in *new-session* | *list-sessions*) exit 0 ;; esac\n` +
      `exit 1`,
  );

  const { code, out } = await run(["selftest"]);
  expect(out).toContain("PASS  doctor");
  expect(out).toContain("FAIL  tui: Home never drew");
  expect(out).toContain("PASS  teardown");
  expect(out).toContain("selftest: FAIL (evidence");
  expect(out).not.toContain("the run stopped with exit");
  expect(code).toBe(1);
}, selftestBound);

test("selftest drives a session of its own, so a Stage's TUI left up does not fail it", async () => {
  // A Stage drives `fvv-tui`, the default name, and may leave it up. Selftest drove that same name,
  // so its start refused ("already running") and the run reported "Home never drew" while the
  // snapshot it printed showed that Stage's healthy screen; teardown then killed that session.
  const { run, upFile, sessionsUp } = await selftestCheckout();
  await writeFile(upFile, "fvv-tui\n");

  const { code, out, launched } = await run(["selftest"], { FVV_SESSION: "fvv-tui" });
  expect(out).toContain("PASS  doctor");
  expect(out).toContain("PASS  tui");
  expect(out).toContain("selftest: PASS");
  expect(out).not.toContain("already running");
  expect(launched).toContain("new-session -d -s fvv-selftest");
  // The Stage's session is still up: selftest tore down only what it started.
  expect(await sessionsUp()).toEqual(["fvv-tui"]);
  expect(code).toBe(0);
}, selftestBound);

test("selftest reclaims the leftover session of the name it reserves", async () => {
  // fvv-selftest is selftest's own name, so a session under it is an interrupted run's leftover: the
  // run stops it and drives a fresh one, instead of refusing for a reason that is not the app's.
  const { run, upFile, sessionsUp } = await selftestCheckout();
  await writeFile(upFile, "fvv-selftest\n");

  const { code, out, launched } = await run(["selftest"]);
  expect(out).toContain("selftest: stopping the leftover session fvv-selftest");
  expect(out).toContain("PASS  tui");
  expect(out).toContain("selftest: PASS");
  expect(launched).toContain("kill-session -t =fvv-selftest:");
  expect(await sessionsUp()).toEqual([]);
  expect(code).toBe(0);
}, selftestBound);

test("the session-name guard covers the commands that drive FVV_SESSION, not selftest", async () => {
  // The guard ran at load time, before dispatch, so `FVV_SESSION=a.b bun run fvv selftest` exited 2
  // though selftest names its own session and ignores FVV_SESSION.
  const { run } = await selftestCheckout();
  const selftest = await run(["selftest"], { FVV_SESSION: "a.b" });
  expect(selftest.out).not.toContain("may hold only letters");
  expect(selftest.out).toContain("selftest: PASS");
  expect(selftest.code).toBe(0);

  // The commands that act on that name still refuse one tmux could never target again, before they
  // touch a session or an argument.
  for (const args of [["start"], ["keys", "j"], ["wait", "Home"], ["snap", "x.txt"], ["stop"], ["doctor"], ["cleanup"]]) {
    const { code, out } = await run(args, { FVV_SESSION: "a.b" });
    expect(out).toContain("may hold only letters");
    expect(code).toBe(2);
  }
}, selftestBound);

test("doctor fails a checkout without sqlite3", async () => {
  // ensure_store copies a worktree's store through sqlite3, so a checkout without it passed doctor
  // and then failed the copy. A FAIL line, like bun's and gh's, so the instance is not driven.
  const { dir, run, stub, pathWithout } = await fakeCheckout();
  await mkdir(join(dir, "node_modules"), { recursive: true });
  await stub("gh", "exit 0");
  // Every other command doctor reaches for is still there: sqlite3 is the only one missing.
  const path = await pathWithout("sqlite3", [
    "bash",
    "bun",
    "sh",
    "git",
    "cksum",
    "cut",
    "tr",
    "sed",
    "grep",
    "cat",
    "date",
    "mkdir",
    "rm",
    "mv",
    "sleep",
  ]);

  const { code, out } = await run(["doctor"], { PATH: path });
  expect(out).toContain("FAIL  sqlite3");
  expect(out).not.toContain("FAIL  bun");
  expect(out).not.toContain("FAIL  node_modules");
  expect(code).toBe(1);
});

test("doctor reads this checkout and runs to the end", async () => {
  // A doctor that dies on the way prints nothing past the checkout line, so this run catches it.
  const { out } = await runFvv(root, ["doctor"]);
  expect(out).toContain("checkout ");
  // Doctor runs to the end: the session and store lines are the last ones it prints.
  expect(out).toMatch(/no fvv TUI session|sandbox store tracks|no sandbox store yet/);
  expect(out).not.toMatch(/127\.0\.0\.1|api\/boot|sandbox pid/);
});
