// The pre-commit hook's last step: warns when a commit changes more hand-written lines than one
// sitting reads (AGENTS.md, Commits). It never blocks the commit. Lines a tool writes do not count: the
// lock file, fixtures, snapshots, and a rename's unchanged lines.
//
//   bun scripts/commit-size.ts
//       Reads what the repository in this directory has staged, and warns on stderr when it is over.

/** The hand-written lines a commit may change before the warning: AGENTS.md aims under about 200. */
const LIMIT = 250;

/** Files whose every line a tool or a fixture owns. */
const NOT_WRITTEN = /(?:^|\/)(?:bun\.lock|fixtures\.ts|fixtures\/.*|[^/]+\.snap)$/;

/** Runs `git` in `cwd`, returning its stdout as it is, or null when git fails. */
const git = (cwd: string, argv: string[]): string | null => {
  const child = Bun.spawnSync(["git", "--literal-pathspecs", "-C", cwd, ...argv], { stdout: "pipe", stderr: "ignore" });
  return child.exitCode === 0 ? child.stdout.toString() : null;
};

/** The staged diff in one format, a rename read as one file however many the commit holds. */
const staged = (cwd: string, format: string[], paths: string[] = []): string => {
  const out = git(cwd, ["diff", "--cached", "-M", "-l0", "--no-ext-diff", "--no-color", ...format, "--", ...paths]);
  if (out === null) throw new Error(`git diff --cached failed in ${cwd}`);
  return out;
};

/** One staged file: the lines it adds and removes, and the path it had before a rename. */
interface StagedFile {
  before: string;
  path: string;
  changed: number;
}

const stagedFiles = (cwd: string): StagedFile[] => {
  // Each record is `added\tremoved\tpath`, and a rename leaves the path out and adds two of its own.
  const fields = staged(cwd, ["--numstat", "-z"]).split("\0");
  const files: StagedFile[] = [];
  for (let at = 0; at < fields.length; at++) {
    const [added, removed, ...rest] = fields[at]!.split("\t");
    if (removed === undefined) continue;
    // A binary file's counts are `-`.
    const changed = (Number(added) || 0) + (Number(removed) || 0);
    const path = rest.join("\t");
    if (path !== "") files.push({ before: path, path, changed });
    else files.push({ before: fields[++at]!, path: fields[++at]!, changed });
  }
  return files;
};

/** The line numbers bun writes in `source`: each inline snapshot's, below the line that opens it. */
const snapshotLines = (source: string): Set<number> => {
  const lines = new Set<number>();
  for (const { 0: text, index } of source.matchAll(/toMatch(?:ThrownError)?InlineSnapshot\(\s*`(?:\\[\s\S]|[^\\`])*`/g)) {
    const first = source.slice(0, index).split("\n").length;
    for (let line = first + 1; line < first + text.split("\n").length; line++) lines.add(line);
  }
  return lines;
};

/** The changed lines of one test file but those inside its inline snapshots. */
const changedBesidesSnapshots = (cwd: string, { before, path }: StagedFile): number => {
  const old = snapshotLines(git(cwd, ["show", `HEAD:${before}`]) ?? "");
  const now = snapshotLines(git(cwd, ["show", `:${path}`]) ?? "");
  const outside = (written: Set<number>, start: string, count = "1"): number =>
    Array.from({ length: Number(count) }, (_, at) => Number(start) + at).filter((line) => !written.has(line)).length;
  // With no context lines around a hunk, its header names exactly the lines that changed.
  const hunks = staged(cwd, ["-U0"], [before, path]).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm);
  return [...hunks].reduce((sum, [, from, removed, to, added]) => sum + outside(old, from!, removed) + outside(now, to!, added), 0);
};

/** What the owner of an oversized staged commit is told, or null for one of a readable size. A merge's
 * lines were reviewed in their own commits. */
export const sizeWarning = (cwd: string): string | null => {
  if (git(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]) !== null) return null;
  const lines = stagedFiles(cwd)
    .filter(({ path }) => !NOT_WRITTEN.test(path))
    .reduce((sum, file) => sum + (file.path.endsWith(".test.ts") ? changedBesidesSnapshots(cwd, file) : file.changed), 0);
  if (lines <= LIMIT) return null;
  return `warning: this commit changes ${lines} hand-written lines, over ${LIMIT}. Split it if it holds more than one step (AGENTS.md, Commits).`;
};

if (import.meta.main) {
  const warning = sizeWarning(process.cwd());
  if (warning !== null) console.error(warning);
}
