import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { sizeWarning } from "./commit-size.ts";

// What git calls a rename and which lines it says changed are the rule itself, so these tests stage
// real files. The repository is built once and each test takes a copy.

const HOOK = join(import.meta.dir, "..", ".githooks", "pre-commit");

let root: string;
let copies = 0;

/** `count` lines, no two the same, each naming `word`. */
const lines = (count: number, word = "line"): string => Array.from({ length: count }, (_, at) => `${word} ${at}\n`).join("");

/** A test file whose one inline snapshot draws `rows`. */
const snapshotTest = (rows: string): string => `test("x", () => {\n  expect(screen()).toMatchInlineSnapshot(\`\n${rows}  \`);\n});\n`;

const run = (cwd: string, argv: string[], env: Record<string, string> = {}): { code: number; out: string } => {
  const child = Bun.spawnSync(argv, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: child.exitCode, out: `${child.stdout.toString()}${child.stderr.toString()}` };
};

const git = (cwd: string, ...argv: string[]): void => {
  const { code, out } = run(cwd, ["git", ...argv]);
  if (code !== 0) throw new Error(`git ${argv.join(" ")}: ${out}`);
};

const write = (dir: string, files: Record<string, string>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-view-size-"));
  const base = join(root, "base");
  write(base, { "src/long.ts": lines(400), "src/x.test.ts": snapshotTest(lines(300, "old row")) });
  git(base, "init", "-q", "-b", "main");
  git(base, "config", "user.email", "size@forge-view.test");
  git(base, "config", "user.name", "size");
  git(base, "add", ".");
  git(base, "commit", "-qm", "base");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A copy of the repository with `files` written over it and everything staged. */
const staging = (files: Record<string, string>): string => {
  const dir = join(root, `copy-${copies++}`);
  cpSync(join(root, "base"), dir, { recursive: true });
  write(dir, files);
  git(dir, "add", "-A");
  return dir;
};

test("a commit over 250 changed lines is warned about, and one of 250 is not", () => {
  expect(sizeWarning(staging({ "src/a.ts": lines(150), "docs/a.md": lines(100) }))).toBeNull();
  expect(sizeWarning(staging({ "src/a.ts": lines(150), "docs/a.md": lines(101) }))).toContain("changes 251 hand-written lines, over 250");
  // A removed line is one the owner reads too.
  expect(sizeWarning(staging({ "src/long.ts": "" }))).toContain("changes 400 hand-written lines");
});

test("the lock file, fixtures and snapshot files do not count", () => {
  const files = { "bun.lock": lines(300), "src/fixtures.ts": lines(300), "test/fixtures/repo.json": lines(300), "src/x.snap": lines(300) };
  expect(sizeWarning(staging(files))).toBeNull();
  // A name that only ends like one of them counts.
  expect(sizeWarning(staging({ "src/my-fixtures.ts": lines(300) }))).toContain("changes 300");
});

test("an inline snapshot's rows do not count, and the test's own lines do", () => {
  const redrawn = snapshotTest(lines(300, "new \\` row"));
  expect(sizeWarning(staging({ "src/x.test.ts": redrawn }))).toBeNull();
  expect(sizeWarning(staging({ "src/x.test.ts": `${redrawn}${lines(260, "// more")}` }))).toContain("changes 260 hand-written lines");
});

test("a rename counts only the lines it edits", () => {
  const dir = staging({});
  git(dir, "mv", "src/long.ts", "src/moved.ts");
  git(dir, "mv", "src/x.test.ts", "src/y.test.ts");
  expect(sizeWarning(dir)).toBeNull();
  write(dir, { "src/moved.ts": `${lines(400)}${lines(251, "more")}` });
  git(dir, "add", "-A");
  expect(sizeWarning(dir)).toContain("changes 251 hand-written lines");
});

test("a merge is not warned about: its lines were read in their own commits", () => {
  const dir = staging({ "src/a.ts": lines(300) });
  git(dir, "checkout", "-q", "-b", "side");
  git(dir, "commit", "-qm", "side");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "--no-commit", "side");
  expect(sizeWarning(dir)).toBeNull();
});

test("the pre-commit hook warns after a green gate and lets the commit through, and a red gate still blocks", () => {
  const dir = staging({ "src/a.ts": lines(300) });
  const bin = join(root, "bin");
  // `bun` on PATH answers the gate with `GATE` and runs this repo's script for the rest.
  mkdirSync(bin);
  writeFileSync(join(bin, "bun"), `#!/bin/sh\n[ "$1" = run ] && exit "$GATE"\nexec "$REAL" "${join(import.meta.dir, "..")}/$1"\n`, { mode: 0o755 });
  const hook = (gate: string, real = process.execPath): { code: number; out: string } =>
    run(dir, ["sh", HOOK], { PATH: `${bin}:${process.env.PATH ?? ""}`, GATE: gate, REAL: real });

  expect(hook("0")).toEqual({ code: 0, out: expect.stringContaining("changes 300 hand-written lines") });
  expect(hook("3")).toEqual({ code: 3, out: "" });
  // A warning that cannot be worked out blocks nothing.
  expect(hook("0", "/usr/bin/false").code).toBe(0);
});
