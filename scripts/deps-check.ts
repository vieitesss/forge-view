// `bun run check` fails when node_modules holds a package that bun.lock does not list. `bun install`
// drops a package from the lock and leaves its directory on disk, and tsc then resolves imports
// against it, so the gate would pass on a tree a clean clone fails.
//
//   bun scripts/deps-check.ts
//       One line per orphan directory under node_modules, exit 1; silent and exit 0 when the two agree.

import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/** Whether the first structural character at or after `from` closes an object or an array. */
const closesNext = (text: string, from: number): boolean => {
  for (let index = from; index < text.length; index++) {
    const char = text.charAt(index);
    if (char === " " || char === "\n" || char === "\t" || char === "\r") continue;
    return char === "}" || char === "]";
  }
  return false;
};

/**
 * bun.lock is JSONC: bun writes a trailing comma before every closing brace and bracket, which JSON
 * rejects. bun 1.3.4 offers no reader for it (`Bun.JSONC` is undefined and `Bun.file().json()`
 * refuses the file), so the commas come out here. Characters inside a string stay as they are.
 */
const withoutTrailingCommas = (text: string): string => {
  let out = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index);
    if (quoted) {
      if (char === "\\") {
        out += char + text.charAt(index + 1);
        index++;
      } else {
        if (char === '"') quoted = false;
        out += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "," && closesNext(text, index + 1)) continue;
    out += char;
  }
  return out;
};

/** The top-level package names `lock` lists. */
export const lockNames = (lock: string): Set<string> => {
  const { packages = {} } = JSON.parse(withoutTrailingCommas(lock)) as Lock;
  return new Set(Object.keys(packages).map(topLevel));
};

/** The directories `node_modules` holds that `listed` does not: a package the lock covers is not an orphan. */
export const unlisted = (directories: string[], listed: Set<string>): string[] =>
  directories.filter((name) => !listed.has(name)).sort();

/**
 * The package directories under `root/node_modules`, scoped ones as `@scope/name`. Dot-directories
 * are bun's own (`.bin` holds links, `.cache` holds downloads), and a symlink is no directory here.
 */
const installed = (root: string): string[] => {
  const directory = join(root, "node_modules");
  if (!existsSync(directory)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!entry.name.startsWith("@")) {
      names.push(entry.name);
      continue;
    }
    for (const scoped of readdirSync(join(directory, entry.name), { withFileTypes: true }))
      if (scoped.isDirectory()) names.push(`${entry.name}/${scoped.name}`);
  }
  return names;
};

/** Every package directory in `root/node_modules` that `root/bun.lock` does not list, sorted. */
export const orphans = (root: string): string[] =>
  unlisted(installed(root), lockNames(readFileSync(join(root, "bun.lock"), "utf8")));

if (import.meta.main) {
  const found = orphans(root);
  for (const name of found)
    console.error(`node_modules/${name} is not in bun.lock: run rm -rf node_modules && bun install`);
  if (found.length) process.exit(1);
}
