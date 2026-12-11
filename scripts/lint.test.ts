import { expect, test } from "bun:test";

import { messageFor, reExportRule, seamRule, timingRule, violationsFor } from "./lint.ts";

/** The timing rule's message for one line of a test file, or null when the line is allowed. */
const flagged = (line: string): string | null => messageFor(timingRule, "src/test.test.ts", line);

test("a test that times its own work is pointed at the counters", () => {
  expect(flagged("const started = performance.now();")).toContain("measuredBreaks()");
  expect(flagged("const started = performance.now();")).toContain("probe count");
});

test("a test that sleeps is pointed at the event and the fake Clock, whatever it waits on", () => {
  expect(flagged("await Bun.sleep(1);")).toContain("fake Clock");
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, 5));")).toContain("fake Clock");
  expect(flagged("setTimeout(() => { db.exec(\"COMMIT\"); }, 300);")).toContain("fake Clock");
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

/** The seam rule's message for one line of a web module, or null when the line is allowed. */
const reachesTui = (line: string): string | null => messageFor(seamRule, "src/web/page.ts", line);

test("a website module that imports from the TUI is pointed at the core", () => {
  expect(reachesTui('import { PIECE, inkFor } from "../tui/diff-ink.ts";')).toContain("src/diff.ts");
  expect(reachesTui('import { FOLD } from "../../tui/icons.ts";')).toContain("src/diff.ts");
  // The `from` of an import split over lines, a side-effect import, and a dynamic one.
  expect(reachesTui('} from "../tui/diff-view.ts";')).toContain("src/diff.ts");
  expect(reachesTui('import "../tui/palette.ts";')).toContain("src/diff.ts");
  expect(reachesTui('const view = await import("../tui/diff-view.ts");')).toContain("src/diff.ts");
});

test("the core and the module beside it are not the TUI", () => {
  expect(reachesTui('import { inkFor, type Ink } from "../diff-ink.ts";')).toBeNull();
  expect(reachesTui('import { rowsOf, startsOpen } from "../diff.ts";')).toBeNull();
  expect(reachesTui('import { tuiNotes } from "./tui-notes.ts";')).toBeNull();
  expect(reachesTui('const label = "see src/tui for the panel";')).toBeNull();
});

test("the seam rule reads the website, not the TUI", () => {
  expect(seamRule.files).toEqual(["src/web/**/*.ts"]);
});

/** The lines of one module's text the re-export rule reports, as the gate numbers them. */
const reExportsAt = (path: string, text: string): number[] =>
  violationsFor(reExportRule, path, text).map((violation) => violation.line);

test("a module that hands a name it imports straight on is pointed at the folder's index.ts", () => {
  expect(reExportsAt("src/web/search.ts", 'export type { SearchIndex } from "../search.ts";\n')).toEqual([1]);
  expect(reExportsAt("src/web/rows.ts", 'export * from "./hrefs.ts";\n')).toEqual([1]);
  // `export { name }` of an imported name, and the same statement split over lines.
  expect(
    reExportsAt("src/web/layout.ts", 'import { repoShort } from "../repo-id.ts";\nexport { repoShort };\n'),
  ).toEqual([2]);
  expect(reExportsAt("src/web/rows.ts", 'import { repoHref } from "./hrefs.ts";\nexport {\n  repoHref,\n};\n')).toEqual([
    2,
  ]);
  // The alias is the exported name; the name handed on is the one that was imported.
  expect(reExportsAt("src/web/layout.ts", 'import { a } from "./hrefs.ts";\nexport { a as b };\n')).toEqual([2]);
  expect(
    reExportsAt("src/web/layout.ts", 'import { a as localA } from "./hrefs.ts";\nexport { localA as b };\n'),
  ).toEqual([2]);
});

test("export text a comment or a template string carries is no re-export", () => {
  expect(reExportsAt("src/web/notes.ts", '/*\nexport { x } from "./y.ts";\n*/\n')).toEqual([]);
  expect(reExportsAt("src/web/notes.ts", 'const s = `\nexport { x } from "./y.ts";\n`;\n')).toEqual([]);
  // What a comment or a template holds masks its own lines, and nothing after them.
  expect(reExportsAt("src/web/notes.ts", '/* note */\nconst s = `x`;\nexport { x } from "./y.ts";\n')).toEqual([3]);
});

test("a backtick in a double-quoted string hides no re-export after it", () => {
  expect(
    reExportsAt("src/web/notes.ts", 'import { a } from "./x.ts";\nconst s = "`";\nexport { a };\nconst u = "`";\n'),
  ).toEqual([3]);
});

test("a backtick in a single-quoted string hides no re-export after it", () => {
  expect(
    reExportsAt("src/web/notes.ts", "import { a } from './x.ts';\nconst s = '`';\nexport { a };\nconst u = '`';\n"),
  ).toEqual([3]);
});

test("a backtick after // hides no re-export after it", () => {
  expect(reExportsAt("src/web/notes.ts", 'import { a } from "./x.ts";\n// use `\nexport { a };\n// `\n')).toEqual([3]);
});

test("/* inside a string hides no re-export after it", () => {
  expect(
    reExportsAt("src/web/notes.ts", 'import { a } from "./x.ts";\nconst s = "/*";\nexport { a };\nconst u = "*/";\n'),
  ).toEqual([3]);
});

test("a module that exports the names it declares is no re-export", () => {
  expect(reExportsAt("src/web/hrefs.ts", "export const repoHref = (repo: string): string => repo;\n")).toEqual([]);
  expect(reExportsAt("src/web/hrefs.ts", "const repoHref = 1;\nexport { repoHref };\n")).toEqual([]);
});

test("a re-export belongs in the folder's index.ts, and a name that only ends in index.ts is no index", () => {
  expect(reExportsAt("src/store/index.ts", 'export { openStore } from "./store.ts";\n')).toEqual([]);
  expect(reExportsAt("src/search-index.ts", 'export { search } from "./search.ts";\n')).toEqual([1]);
});

test("an allowlisted module keeps its re-exports, and the entry covers no other file", () => {
  const allowlisted = { ...reExportRule, skip: (path: string): boolean => path === "src/web/shim.ts" };

  expect(violationsFor(allowlisted, "src/web/shim.ts", 'export * from "./hrefs.ts";\n')).toEqual([]);
  expect(violationsFor(allowlisted, "src/web/other.ts", 'export * from "./hrefs.ts";\n')).toHaveLength(1);
});

test("the one lock hold a message cannot order is allowed, and only that line", () => {
  const store = "src/store/store.test.ts";
  const lock = 'setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);';

  expect(messageFor(timingRule, store, lock)).toBeNull();
  // Another timer in the same file, and the same timer in another file, are still violations.
  expect(messageFor(timingRule, store, "await new Promise((r) => setTimeout(r, 5));")).toContain("fake Clock");
  expect(messageFor(timingRule, "src/store/other.test.ts", lock)).toContain("fake Clock");
});
