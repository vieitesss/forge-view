import { expect, test } from "bun:test";

import {
  entryImportRule,
  ghostRule,
  messageFor,
  reExportRule,
  sqliteExecRule,
  timingRule,
  unusedExports,
  violationsFor,
} from "./lint.ts";

/** The timing rule's message for one line of a test file, or null when the line is allowed. */
const flagged = (line: string): string | null => messageFor(timingRule, "src/test.test.ts", line);

test("a test that times its own work is pointed at the counters", () => {
  expect(flagged("const started = performance.now();")).toContain("measuredBreaks()");
});

test("a test that sleeps is pointed at the event and the fake Clock, whatever it waits on", () => {
  expect(flagged("await Bun.sleep(1);")).toContain("fake Clock");
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, 5));")).toContain("fake Clock");
  expect(flagged("setTimeout(() => { db.run(\"COMMIT\"); }, 300);")).toContain("fake Clock");
  // A delay the line does not spell out could be any delay, so it is not read as no wait.
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, DELAY_MS));")).toContain("fake Clock");
});

test("a yield is not a sleep, and a timer a test never schedules is no violation", () => {
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, 0));")).toBeNull();
  expect(flagged("setTimeout(() => redraw(), 0);")).toBeNull();
  expect(flagged("const timer = spyOn(globalThis, \"setTimeout\");")).toBeNull();
  expect(flagged("const clock = fakeClock();")).toBeNull();
});

test("the rule reads the test files, not the code they drive", () => {
  expect(timingRule.files).toEqual(["src/**/*.test.ts", "scripts/**/*.test.ts"]);
});

/** The lines of one module's text the re-export rule reports, as the gate numbers them. */
const reExportsAt = (path: string, text: string): number[] =>
  violationsFor(reExportRule, path, text).map((violation) => violation.line);

test("a module that hands a name it imports straight on is pointed at the folder's index.ts", () => {
  expect(reExportsAt("src/sample/search.ts", 'export type { SearchIndex } from "../search.ts";\n')).toEqual([1]);
  expect(reExportsAt("src/sample/rows.ts", 'export * from "./hrefs.ts";\n')).toEqual([1]);
  // `export { name }` of an imported name, and the same statement split over lines.
  expect(
    reExportsAt("src/sample/layout.ts", 'import { repoShort } from "../repo-id.ts";\nexport { repoShort };\n'),
  ).toEqual([2]);
  expect(reExportsAt("src/sample/rows.ts", 'import { repoHref } from "./hrefs.ts";\nexport {\n  repoHref,\n};\n')).toEqual([
    2,
  ]);
  // The alias is the exported name; the name handed on is the one that was imported.
  expect(reExportsAt("src/sample/layout.ts", 'import { a } from "./hrefs.ts";\nexport { a as b };\n')).toEqual([2]);
  expect(
    reExportsAt("src/sample/layout.ts", 'import { a as localA } from "./hrefs.ts";\nexport { localA as b };\n'),
  ).toEqual([2]);
});

test("export text a comment or a template string carries is no re-export", () => {
  expect(reExportsAt("src/sample/notes.ts", '/*\nexport { x } from "./y.ts";\n*/\n')).toEqual([]);
  expect(reExportsAt("src/sample/notes.ts", 'const s = `\nexport { x } from "./y.ts";\n`;\n')).toEqual([]);
  // What a comment or a template holds masks its own lines, and nothing after them.
  expect(reExportsAt("src/sample/notes.ts", '/* note */\nconst s = `x`;\nexport { x } from "./y.ts";\n')).toEqual([3]);
});

test("a backtick in a double-quoted string hides no re-export after it", () => {
  expect(
    reExportsAt("src/sample/notes.ts", 'import { a } from "./x.ts";\nconst s = "`";\nexport { a };\nconst u = "`";\n'),
  ).toEqual([3]);
});

test("a backtick in a single-quoted string hides no re-export after it", () => {
  expect(
    reExportsAt("src/sample/notes.ts", "import { a } from './x.ts';\nconst s = '`';\nexport { a };\nconst u = '`';\n"),
  ).toEqual([3]);
});

test("a backtick after // hides no re-export after it", () => {
  expect(reExportsAt("src/sample/notes.ts", 'import { a } from "./x.ts";\n// use `\nexport { a };\n// `\n')).toEqual([3]);
});

test("/* inside a string hides no re-export after it", () => {
  expect(
    reExportsAt("src/sample/notes.ts", 'import { a } from "./x.ts";\nconst s = "/*";\nexport { a };\nconst u = "*/";\n'),
  ).toEqual([3]);
});

test("a module that exports the names it declares is no re-export", () => {
  expect(reExportsAt("src/sample/hrefs.ts", "export const repoHref = (repo: string): string => repo;\n")).toEqual([]);
  expect(reExportsAt("src/sample/hrefs.ts", "const repoHref = 1;\nexport { repoHref };\n")).toEqual([]);
});

test("a re-export belongs in the folder's index.ts, and a name that only ends in index.ts is no index", () => {
  expect(reExportsAt("src/store/index.ts", 'export { openStore } from "./store.ts";\n')).toEqual([]);
  expect(reExportsAt("src/search-index.ts", 'export { search } from "./search.ts";\n')).toEqual([1]);
});

test("an allowlisted module keeps its re-exports, and the entry covers no other file", () => {
  const allowlisted = { ...reExportRule, skip: (path: string): boolean => path === "src/sample/shim.ts" };

  expect(violationsFor(allowlisted, "src/sample/shim.ts", 'export * from "./hrefs.ts";\n')).toEqual([]);
  expect(violationsFor(allowlisted, "src/sample/other.ts", 'export * from "./hrefs.ts";\n')).toHaveLength(1);
});

test("the one lock hold a message cannot order is allowed, and only that line", () => {
  const store = "src/store/store.test.ts";
  const lock = 'setTimeout(() => { db.run("COMMIT"); db.close(); }, 300);';

  expect(messageFor(timingRule, store, lock)).toBeNull();
  // Another timer in the same file, and the same timer in another file, are still violations.
  expect(messageFor(timingRule, store, "await new Promise((r) => setTimeout(r, 5));")).toContain("fake Clock");
  expect(messageFor(timingRule, "src/store/other.test.ts", lock)).toContain("fake Clock");
});

/** The entry rule's message for one line of one module, or null when the line is allowed. */
const reachedPastEntry = (line: string, path = "src/sample/page.ts"): string | null =>
  messageFor(entryImportRule, path, line);

test("an import that reaches past a folder's index.ts is pointed at it", () => {
  expect(reachedPastEntry('import type { Item } from "../github/items.ts";')).toContain("index.ts");
  expect(reachedPastEntry('import { claimFrontEnd } from "./store/session.ts";')).toContain("index.ts");
  expect(reachedPastEntry('import { type FrontEnd, frontEndsOn } from "../src/store/session.ts";')).toContain(
    "index.ts",
  );
  // A dynamic import names a module the same way `from` does.
  expect(reachedPastEntry('const { linkRows } = await import("../github/rows.ts");')).toContain("index.ts");
});

test("the folders' own files import each other by path, and the gate reads no sample of its own", () => {
  const violations = (path: string, line: string): number =>
    violationsFor(entryImportRule, path, `${line}\n`).length;

  expect(violations("src/github/index.ts", 'import { linkRows } from "./links.ts";')).toBe(0);
  expect(violations("src/store/index.ts", 'import { openStore } from "./store.ts";')).toBe(0);
  // The rule's samples are the strings it rejects.
  expect(violations("scripts/lint.test.ts", 'import type { Item } from "../github/items.ts";')).toBe(0);
  expect(violations("src/sample/page.ts", 'import type { Item } from "../github/items.ts";')).toBe(1);
  // A file in one folder still imports the other through its index.ts.
  expect(violations("src/store/store.ts", 'import { CACHE_SCHEMA_VERSION } from "../github/schema.ts";')).toBe(1);
});

test("an import through the folder's index.ts, or from a module outside it, is no violation", () => {
  expect(reachedPastEntry('import type { Item } from "../github/index.ts";')).toBeNull();
  expect(reachedPastEntry('import { openStore } from "./store/index.ts";')).toBeNull();
  expect(reachedPastEntry('import { ago } from "../home.ts";')).toBeNull();
  // A package path that holds a folder's name names no file in this repo.
  expect(reachedPastEntry('import { x } from "@x/store/y";')).toBeNull();
  expect(reachedPastEntry('import { x } from "@x/github/y";')).toBeNull();
  // A path in a string that is not an import names no module.
  expect(reachedPastEntry('expect(columnOf("src/github/app/auth.ts")).toBe(2);')).toBeNull();
});

test("the rule reads the scripts, not only the modules under src", () => {
  const line = 'import { openStore } from "../src/store/store.ts";\n';

  expect(violationsFor(entryImportRule, "scripts/x.ts", line)).toHaveLength(1);
});

test("the deprecated bun:sqlite exec is pointed at Database.run, and RegExp.exec is no violation", () => {
  expect(messageFor(sqliteExecRule, "src/store/store.ts", 'db.exec("PRAGMA busy_timeout = 5000");')).toContain("run");
  expect(messageFor(sqliteExecRule, "src/store/store.ts", "db.exec(`CREATE TABLE t ${schema}`);")).toContain("run");
  expect(messageFor(sqliteExecRule, "src/search.ts", "const match = pattern.exec(text);")).toBeNull();
  // The rule's own samples are the strings it rejects.
  expect(violationsFor(sqliteExecRule, "scripts/lint.test.ts", 'db.exec("PRAGMA");')).toEqual([]);
});

test("a \"ghost\" literal is pointed at GHOST_AUTHOR, and the constant's own file and the tests keep theirs", () => {
  const ghost = (path: string, line: string): number => violationsFor(ghostRule, path, line).length;
  expect(ghost("src/tui/home.ts", 'const who = item.author ?? "ghost";')).toBe(1);
  expect(ghost("src/notes.ts", "author: first.author ?? 'ghost',")).toBe(1);
  // A doc comment names the login in backticks, as it names any code.
  expect(ghost("src/notes.ts", "/** `ghost` when GitHub gave none. */")).toBe(0);
  expect(ghost("src/notes.ts", "author: first.author ?? GHOST_AUTHOR,")).toBe(0);
  expect(ghost("src/notes.ts", 'const label = "ghostly";')).toBe(0);
  expect(ghost("src/github/types.ts", 'export const GHOST_AUTHOR = "ghost";')).toBe(0);
  expect(ghost("src/tui/home.test.ts", 'expect(text).toContain("ghost");')).toBe(0);
});

test("a template-literal ghost is a literal too, and a comment that names the login is prose", () => {
  const ghosts = (path: string, text: string): number[] =>
    violationsFor(ghostRule, path, text).map((violation) => violation.line);
  expect(ghosts("src/tui/home.ts", "const who = item.author ?? `ghost`;")).toEqual([1]);
  // A line comment, a doc comment's `*` line and a trailing comment are not literals; the code
  // between them still is, and `src/notes.ts:260` keeps its own backticked `ghost` clean.
  expect(ghosts("src/tui/home.ts", '// GitHub names a "ghost" author')).toEqual([]);
  expect(ghosts("src/tui/home.ts", 'const who = item.author ?? name; // never "ghost"')).toEqual([]);
  expect(
    ghosts(
      "src/notes.ts",
      [
        "/** Who wrote the body: `owner` or `agent` for a Note, a login for a GitHub Comment, `ghost`",
        ' * when GitHub gave none. A `"ghost"` here is prose.',
        " */",
        'const who = item.author ?? "ghost";',
      ].join("\n"),
    ),
  ).toEqual([4]);
});

/** The exports the unused-export rule reports in a repo of these files, as `path:line name`. */
const unusedIn = (files: Record<string, string>, kept: Array<{ path: string; name: string }> = []): string[] =>
  unusedExports(new Map(Object.entries(files)), kept).map(({ path, line, message }) => `${path}:${line} ${message.split(":")[0]}`);

test("an export only tests use is reported, a value or a type, and one the app imports is not", () => {
  const files = {
    "src/a.ts": "export const used = 1;\nexport const tested = 2;\nexport interface Shape {}\nexport type { Other };\n",
    "src/a.test.ts": 'import { used, tested, type Shape } from "./a.ts";\n',
    "src/main.ts": 'import { used as one } from "./a.ts";\n',
  };
  expect(unusedIn(files)).toEqual(["src/a.ts:2 tested", "src/a.ts:3 Shape"]);
  // A script is a caller as good as the app, and a module that serves tests is not one.
  expect(unusedIn({ ...files, "scripts/try.ts": 'import { tested, type Shape } from "../src/a.ts";\n' })).toEqual([]);
  expect(unusedIn({ ...files, "src/a-testing.ts": 'import { tested } from "./a.ts";\nexport const helper = tested;\n' })).toHaveLength(2);
});

test("a folder's index.ts is a use only when the app takes the name from it", () => {
  const files = {
    "src/f/x.ts": "export const x = 1;\nexport const y = 2;\nexport type Z = 3;\n",
    "src/f/index.ts": 'export { x, y as why, type Z } from "./x.ts";\n',
    "src/f/x.test.ts": 'import { x, why } from "./index.ts";\n',
    "src/main.ts": 'import { why, type Z } from "./f/index.ts";\n',
  };
  expect(unusedIn(files)).toEqual(["src/f/x.ts:1 x"]);
  expect(unusedIn({ ...files, "src/f/index.ts": 'export * from "./x.ts";\n', "src/main.ts": 'import { x } from "./f/index.ts";\n' })).toEqual([
    "src/f/x.ts:2 y",
    "src/f/x.ts:3 Z",
  ]);
});

test("an export its own module uses is let through, but not one only named or calling itself", () => {
  expect(unusedIn({ "src/a.ts": "export const LIMIT = 1;\nexport const run = (): number => LIMIT;\nconsole.log({ run });\n" })).toEqual([]);
  expect(
    unusedIn({ "src/a.ts": "export function again(): void { again(); }\n// again\nconst box = { again: 1 };\nconsole.log(box.again);\n" }),
  ).toEqual(["src/a.ts:1 again"]);
});

test("a module taken whole has every export used", () => {
  const module = { "src/a.ts": "export const x = 1;\n" };
  expect(unusedIn({ ...module, "src/main.ts": 'import * as a from "./a.ts";\n' })).toEqual([]);
  expect(unusedIn({ ...module, "src/main.ts": 'const a = await import("./a.ts");\n' })).toEqual([]);
  expect(unusedIn({ ...module, "src/main.ts": 'type A = import("./a.ts").A;\n' })).toEqual([]);
});

test("a kept export is let through, and an entry nothing needs any more is reported", () => {
  const kept = [{ path: "src/a.ts", name: "count" }];
  expect(unusedIn({ "src/a.ts": "export const count = 1;\n" }, kept)).toEqual([]);
  expect(unusedIn({ "src/a.ts": "export const other = 1;\n" }, kept)).toEqual(["src/a.ts:1 other", "scripts/lint.ts:1 remove src/a.ts#count from KEPT_FOR_TESTS"]);
});
