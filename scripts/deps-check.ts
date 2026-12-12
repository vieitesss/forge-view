// `bun run check` fails when node_modules holds a package that bun.lock does not list. `bun install`
// drops a package from the lock and leaves its directory on disk, and tsc then resolves imports
// against it, so the gate would pass on a tree a clean clone fails.
//
//   bun scripts/deps-check.ts
//       One line per orphan directory under node_modules, exit 1; silent and exit 0 when the two agree.

import { existsSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The part of a lock this check reads. */
type Lock = { packages?: Record<string, unknown> };

/**
 * The top-level package name a lock key names. bun keys a second version of a package by its path in
 * the tree, as `debug4/ms` or `@babel/traverse/debug`, so the key's first segment (two for a scope)
 * is the package the directory under node_modules holds.
 */
const topLevel = (key: string): string => {
  const [first = "", second] = key.split("/");
  return key.startsWith("@") && second !== undefined ? `${first}/${second}` : first;
};

/**
 * The lock at `path`, parsed. bun.lock is JSONC, with a trailing comma before every closing brace and
 * bracket and no reader of its own in bun 1.3.4 (`Bun.JSONC` is undefined, `Bun.file().json()`
 * refuses it), but bun's loader reads the file as its lockfile, so requiring it returns the lock.
 * `require` caches by path, so a rewritten lock needs a path of its own.
 */
const readLock = (path: string): Lock => require(path) as Lock;

/**
 * Whether `entry` is a package. A symlink is one: tsc resolves an import through the link, and a
 * clean install has no symlink under node_modules but `.bin`, which the dot-directories below skip.
 */
const isPackage = (entry: Dirent): boolean => entry.isDirectory() || entry.isSymbolicLink();

/** The top-level package names `lock` lists. */
const lockNames = (lock: Lock): Set<string> => new Set(Object.keys(lock.packages ?? {}).map(topLevel));

/** The directories `node_modules` holds that `listed` does not: a package the lock covers is not an orphan. */
export const unlisted = (directories: string[], listed: Set<string>): string[] =>
  directories.filter((name) => !listed.has(name)).sort();

/**
 * The package directories under `root/node_modules`, scoped ones as `@scope/name`. Dot-directories
 * are bun's own (`.bin` holds links, `.cache` holds downloads).
 */
const installed = (root: string): string[] => {
  const directory = join(root, "node_modules");
  if (!existsSync(directory)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!isPackage(entry) || entry.name.startsWith(".")) continue;
    if (!entry.name.startsWith("@")) {
      names.push(entry.name);
      continue;
    }
    for (const scoped of readdirSync(join(directory, entry.name), { withFileTypes: true }))
      if (isPackage(scoped)) names.push(`${entry.name}/${scoped.name}`);
  }
  return names;
};

/** Every package directory in `root/node_modules` that `root/bun.lock` does not list, sorted. */
export const orphans = (root: string): string[] =>
  unlisted(installed(root), lockNames(readLock(join(root, "bun.lock"))));

if (import.meta.main) {
  const found = orphans(root);
  for (const name of found)
    console.error(`node_modules/${name} is not in bun.lock: run rm -rf node_modules && bun install`);
  if (found.length) process.exit(1);
}
