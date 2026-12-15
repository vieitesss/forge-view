// Repo-specific lint rules that tsc and the tests cannot see. `bun run check` runs it.
// Each rule is a fixed pattern, so a violation is mechanical: fix the line, never the rule.
// Output: one `path:line: message` per violation; exit code 1 when there is any.

import { Glob } from "bun";
import ts from "typescript";

export type Rule = {
  /** Files the rule reads, as globs relative to the repo root. */
  files: string[];
  /** Files exempt from the rule. */
  skip?: (path: string) => boolean;
  /** A line the rule lets through on purpose; the entry names the file and the line it allows. */
  allow?: (path: string, line: string) => boolean;
  /** Returns a message for a violating line, or null. */
  check?: (line: string) => string | null;
  /** For a rule that reads a whole file: each violation, and the line its statement starts on. */
  scan?: (text: string) => Array<{ line: number; message: string }>;
};

/** What a timing line is told instead: the counter pattern that owns the waits. */
const TIMED = "count the work instead of timing it (measuredBreaks() in src/tui/diff-view.ts)";
const SLEPT =
  "await the event or advance the fake Clock (src/fake-clock.ts) instead of sleeping; the work a test claims is fast is counted (measuredBreaks() in src/tui/diff-view.ts)";

/** The delay a `setTimeout` call passes, when the line carries one: its last argument. */
const calledDelay = (line: string): string | undefined =>
  /setTimeout\(\s*(?:(?:[^()]|\([^()]*\))*),\s*([^,()]+?)\s*\)/.exec(line)?.[1];

/** The message one line of one file gets, or null: a line the rule allows is no violation. */
export const messageFor = (rule: Rule, path: string, line: string): string | null =>
  rule.allow?.(path, line) === true ? null : (rule.check?.(line) ?? null);

/** Every violation one file has: a line rule reads it a line at a time, a whole-file rule in one pass. */
export const violationsFor = (rule: Rule, path: string, text: string): Array<{ line: number; message: string }> =>
  rule.skip?.(path) === true
    ? []
    : rule.scan
      ? rule.scan(text)
      : text.split("\n").flatMap((line, index) => {
          const message = messageFor(rule, path, line);
          return message === null ? [] : [{ line: index + 1, message }];
        });

/**
 * A timer a test cannot replace with an awaited event, kept on purpose. An entry names the file and
 * the whole line it allows, so another timing call in the same file, or a different line in the
 * same file, still fails. The reason goes on the entry. Nothing in a test asserts how long it takes:
 * the delay is how long a worker holds SQLite's write lock while the main thread is blocked inside
 * the write, and no message can release a lock against that thread. The store's `busy_timeout` is
 * 5000ms, a 16x margin on the 300ms hold.
 */
const TIMING_ALLOWED: Array<{ path: string; line: string }> = [
  {
    path: "src/store/store.test.ts",
    line: 'setTimeout(() => { db.run("COMMIT"); db.close(); }, 300);',
  },
];

/** Whether a line is one the rule deliberately lets through: the same call elsewhere still fails. */
const allowed = (path: string, line: string): boolean =>
  TIMING_ALLOWED.some((entry) => entry.path === path && entry.line === line.trim());

/**
 * A test says what the code does by counting the work it did, or by moving the fake Clock, never by
 * how long this machine took: a gate that reads a loaded machine's frames flakes at random. The
 * counter a test asserts is the work the code already counts; the Clock owns every wait.
 */
export const timingRule: Rule = {
  files: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  // The rule's own samples are the strings it rejects.
  skip: (path) => path === "scripts/lint.test.ts",
  allow: allowed,
  check: (line) => {
    if (/\bperformance\.now\(/.test(line)) return TIMED;
    if (/\bBun\.sleep\(/.test(line)) return SLEPT;
    const delay = calledDelay(line);
    if (delay !== undefined && delay !== "0") return SLEPT;
    return null;
  },
};

/**
 * A re-export hands a name on without owning it, so a caller imports a name from a module that does
 * not define it and the two drift apart. A folder's `index.ts` is the one file that may, because it
 * is the module callers import the folder through; every other file exports what it declares.
 */
const RE_EXPORT = "a re-export belongs in the folder's index.ts: import the name from the module that owns it";

/** The name a binding of an import clause gives it: `A`, `A as B`, `* as B`, `type A` all bind one. */
const importedBindings = (file: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause === undefined) continue;
    const clause = statement.importClause;
    if (clause.name !== undefined) names.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
    else for (const element of bindings.elements) names.add(element.name.text);
  }
  return names;
};

/**
 * The lines a module re-exports on: `export … from`, and `export { name }` of a name it imports.
 * The TypeScript parser reads the module, so a backtick or a `/*` inside a string or a comment is
 * the literal or the prose it is, and hides nothing after it.
 */
export const reExportedLines = (text: string): number[] => {
  const file = ts.createSourceFile("module.ts", text, ts.ScriptTarget.Latest, true);
  const imported = importedBindings(file);
  const lines: number[] = [];
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const clause = statement.exportClause;
    const handsOn =
      statement.moduleSpecifier !== undefined ||
      (clause !== undefined &&
        ts.isNamedExports(clause) &&
        // The name handed on is the one before `as`, which is the one that was imported.
        clause.elements.some((element) => imported.has((element.propertyName ?? element.name).text)));
    if (handsOn) lines.push(file.getLineAndCharacterOfPosition(statement.getStart(file)).line + 1);
  }
  return lines;
};

/** `src/search-index.ts` is not an index.ts: the name is the whole file name of a folder's barrel. */
export const reExportRule: Rule = {
  files: ["src/**/*.ts", "scripts/**/*.ts"],
  skip: (path) => /(?:^|\/)index\.ts$/.test(path),
  scan: (text) => reExportedLines(text).map((line) => ({ line, message: RE_EXPORT })),
};

/**
 * The folders whose `index.ts` every caller imports them through: an import that names a file inside
 * one of them reaches past it and pins the folder's own shape.
 */
const FOLDERS = ["github", "store"];

/** What such an import is told, with the entries it should have named. */
const ENTRY = `import the folder's index.ts (${FOLDERS.map((folder) => `src/${folder}/index.ts`).join(" or ")}), not a file inside it`;

/** The module one import line names, when it names one: `from "…"` or a dynamic `import("…")`. */
const specifierOf = (line: string): string | undefined =>
  /\bfrom\s*["']([^"']+)["']/.exec(line)?.[1] ?? /\bimport\s*\(\s*["']([^"']+)["']/.exec(line)?.[1];

/** Whether a relative specifier names a file inside one of the folders, rather than that folder's
 * entry. A package path that happens to hold a folder's name names no file in this repo. */
const reachesInside = (specifier: string): boolean => {
  if (!specifier.startsWith(".")) return false;
  const parts = specifier.split("/");
  const at = parts.findIndex((part) => FOLDERS.includes(part));
  return at >= 0 && parts.length > at + 1 && parts[at + 1] !== "index.ts";
};

export const entryImportRule: Rule = {
  files: ["src/**/*.ts", "scripts/**/*.ts"],
  // The rule's own samples are the strings it rejects. A folder's own files name each other by the
  // short path (`./links.ts`, `./store.ts`), which names no folder, so the rule lets them through.
  skip: (path) => path === "scripts/lint.test.ts",
  check: (line) => {
    const specifier = specifierOf(line);
    return specifier !== undefined && reachesInside(specifier) ? ENTRY : null;
  },
};

/** What a hard-coded author is told: the constant that owns the name, and the literal it bans. */
const GHOST =
  "name a deleted account's author with GHOST_AUTHOR (src/github/types.ts), not a \"ghost\" literal";

/** The lines a module spells a `ghost` literal on: a string or template literal whose text is the
 * login, and nothing else. The TypeScript parser reads the module, as the re-export rule reads one,
 * so all three quote forms count and a comment, whose prose never becomes a literal, does not. */
const ghostLines = (text: string): number[] => {
  const file = ts.createSourceFile("module.ts", text, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const walk = (node: ts.Node): void => {
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
    if (literal === "ghost") lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    ts.forEachChild(node, walk);
  };
  walk(file);
  return lines;
};

/** The author GitHub names for a deleted account lives in one constant, GHOST_AUTHOR in
 * src/github/types.ts: seven screens once each spelled their own `?? "ghost"`. */
export const ghostRule: Rule = {
  files: ["src/**/*.ts"],
  skip: (path) => path === "src/github/types.ts" || path.endsWith(".test.ts"),
  scan: (text) => ghostLines(text).map((line) => ({ line, message: GHOST })),
};

/** What a deprecated bun:sqlite `exec` call is told instead: `Database.exec` is an alias of `run`. */
const SQLITE_EXEC = "call Database.run, not the deprecated bun:sqlite Database.exec";

export const sqliteExecRule: Rule = {
  files: ["src/**/*.ts", "scripts/**/*.ts"],
  // The rule's own samples are the strings it rejects.
  skip: (path) => path === "scripts/lint.test.ts",
  check: (line) => (/\bdb\.exec\(/.test(line) ? SQLITE_EXEC : null),
};

const rules: Rule[] = [
  timingRule,
  reExportRule,
  entryImportRule,
  ghostRule,
  sqliteExecRule,
  {
    // Code reads time through the injected Clock so tests can fake it.
    files: ["src/**/*.ts"],
    skip: (path) => path === "src/clock.ts" || path.endsWith(".test.ts"),
    check: (line) =>
      /\bDate\.now\(|\bnew Date\(\s*\)/.test(line)
        ? "read the time through the injected Clock (src/clock.ts), not Date.now() or new Date()"
        : null,
  },
  {
    // Nerd Font glyphs live in one place, NF in src/tui/icons.ts, so a screen never carries its own
    // copy of a glyph. They sit in Unicode's private-use areas, as escapes or as literal characters.
    files: ["src/**/*.ts"],
    skip: (path) => path === "src/tui/icons.ts" || path.endsWith(".test.ts"),
    check: (line) =>
      /\\u(?:[eE][0-9a-fA-F]{3}|[fF][0-8][0-9a-fA-F]{2})|\\u\{0*(?:[eE][0-9a-fA-F]{3}|[fF][0-8][0-9a-fA-F]{2}|[fF][0-9a-fA-F]{4}|10[0-9a-fA-F]{4})\}|[-\u{F0000}-\u{10FFFF}]/u.test(
        line,
      )
        ? "take Nerd Font glyphs from NF in src/tui/icons.ts, not a local constant"
        : null,
  },
];

// Imported by `lint.test.ts`, which drives one rule at a time: only the gate's own run reads files.
if (import.meta.main) {
  let violations = 0;
  for (const rule of rules) {
    for (const pattern of rule.files) {
      for await (const path of new Glob(pattern).scan(".")) {
        const text = await Bun.file(path).text();
        for (const found of violationsFor(rule, path, text)) {
          console.log(`${path}:${found.line}: ${found.message}`);
          violations++;
        }
      }
    }
  }
  if (violations) {
    console.log(`lint: ${violations} violation(s)`);
    process.exit(1);
  }
}
