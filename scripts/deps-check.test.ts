import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { lockNames, orphans } from "./deps-check.ts";

const scratch = mkdtempSync(join(tmpdir(), "forge-view-deps-check-"));
afterEach(() => {
  for (const name of readdirSync(scratch)) rmSync(join(scratch, name), { recursive: true, force: true });
});

/** A checkout-shaped directory: the package directories named, and the bun.lock text. */
const checkout = (names: string[], lock: string): string => {
  const root = join(scratch, `checkout-${readdirSync(scratch).length + 1}`);
  for (const name of names) mkdirSync(join(root, "node_modules", name), { recursive: true });
  writeFileSync(join(root, "bun.lock"), lock);
  return root;
};

test("orphans names a package directory neither the lock nor a nested lock key lists", () => {
  const root = checkout(
    ["kept", "@scope/listed", "@scope/nested-only", "left-behind", "@scope/gone", ".bin", ".cache"],
    // bun writes a trailing comma before every closing brace and bracket, and its integrity strings
    // carry characters JSON has to keep as they are.
    `{
  "lockfileVersion": 1,
  "packages": {
    "kept": ["kept@1.0.0", "", {}, "sha512-a,}b"],
    "@scope/listed": ["@scope/listed@2.0.0", "", {}, "sha512-c"],
    "@scope/nested-only/inner": ["inner@3.0.0", "", {}, "sha512-d"],
  },
}
`,
  );

  expect(orphans(root)).toEqual(["@scope/gone", "left-behind"]);
});

test("lockNames reads a key's package: one segment, or two for a scope, whatever the path below it", () => {
  const names = lockNames(`{
  "packages": {
    "bun-types": ["bun-types@1.4.5", "", { "bin": { "bun-types": "cli\\"x,}" } }, "sha512-a"],
    "debug4/ms": ["ms@2.1.3", "", {}, "sha512-b"],
    "@babel/traverse/debug": ["debug@4.4.3", "", {}, "sha512-c"],
  },
}
`);

  expect(names).toEqual(new Set(["bun-types", "debug4", "@babel/traverse"]));
});
