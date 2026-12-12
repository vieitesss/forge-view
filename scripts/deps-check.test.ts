import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { orphans, unlisted } from "./deps-check.ts";

const scratch = mkdtempSync(join(tmpdir(), "forge-view-deps-check-"));
afterEach(() => {
  for (const name of readdirSync(scratch)) rmSync(join(scratch, name), { recursive: true, force: true });
});

/**
 * A checkout-shaped directory: the package directories named, and the bun.lock text. Each call gets a
 * directory of its own, because `require` caches a lock by its path.
 */
const checkout = (names: string[], lock: string): string => {
  const root = mkdtempSync(join(scratch, "checkout-"));
  for (const name of names) mkdirSync(join(root, "node_modules", name), { recursive: true });
  writeFileSync(join(root, "bun.lock"), lock);
  return root;
};

test("unlisted names the directories the lock does not, sorted", () => {
  const listed = new Set(["kept", "@scope/kept"]);

  expect(unlisted(["left-behind", "@scope/gone", "kept", "@scope/kept"], listed)).toEqual([
    "@scope/gone",
    "left-behind",
  ]);
});

test("orphans names a package directory neither the lock nor a nested lock key lists", () => {
  const root = checkout(
    ["kept", "@scope/listed", "@scope/nested-only", "left-behind", "@scope/gone", "debug4", ".bin", ".cache"],
    // bun writes a trailing comma before every closing brace and bracket, and its integrity strings
    // carry characters JSON has to keep as they are.
    `{
  "lockfileVersion": 1,
  "packages": {
    "kept": ["kept@1.0.0", "", {}, "sha512-a,}b"],
    "@scope/listed": ["@scope/listed@2.0.0", "", {}, "sha512-c"],
    "debug4/ms": ["ms@2.1.3", "", {}, "sha512-e"],
    "@scope/nested-only/inner": ["inner@3.0.0", "", {}, "sha512-d"],
  },
}
`,
  );

  expect(orphans(root)).toEqual(["@scope/gone", "left-behind"]);
});

test("orphans names a symlinked package directory too, top-level and under a scope", () => {
  const root = checkout(
    ["kept"],
    `{ "lockfileVersion": 1, "packages": { "kept": ["kept@1.0.0", "", {}, "sha512-a"] } }`,
  );
  // tsc resolves an import through a link as through a directory, so a link orphan is an orphan.
  const target = mkdtempSync(join(scratch, "target-"));
  symlinkSync(target, join(root, "node_modules", "fvlink"));
  mkdirSync(join(root, "node_modules", "@zz"));
  symlinkSync(target, join(root, "node_modules", "@zz", "linked"));

  expect(orphans(root)).toEqual(["@zz/linked", "fvlink"]);
});
