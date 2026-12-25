// Repo-specific lint rules that tsc and the tests cannot see. `bun run check` runs it.
// Each rule is a fixed pattern, so a violation is mechanical: fix the line, never the rule.
// Output: one `path:line: message` per violation; exit code 1 when there is any.

import { Glob } from "bun";
import { posix } from "node:path";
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

/** Modules that serve the tests under a name that does not say so (`*.test.ts` and `*-testing.ts` do). */
const TEST_SUPPORT: ReadonlySet<string> = new Set([
  "src/counting-store.ts",
  "src/fake-clock.ts",
  "src/fixtures.ts",
  "src/local/throwaway.ts",
  "src/settle.ts",
  "src/tui/keymap-doc.ts",
  "src/tui/printable.ts",
]);

/** Whether a module is a test or serves only tests: its exports are theirs, and its imports are no use. */
const servesTests = (path: string): boolean => /(?:\.test|-testing)\.ts$/.test(path) || TEST_SUPPORT.has(path);

/** Exports the app never uses, kept on purpose. An entry the app starts to use, or that is gone, fails. */
const KEPT_FOR_TESTS: ReadonlyArray<{ path: string; name: string }> = [
  // Counters: a test counts the work a module did, as the timing rule asks.
  { path: "src/diff-ink.ts", name: "tokenisedLines" },
  { path: "src/highlight.ts", name: "highlighterBuilds" },
  { path: "src/tui/body.ts", name: "tagScanReads" },
  { path: "src/tui/diff-view.ts", name: "builtLineLists" },
  { path: "src/tui/diff-view.ts", name: "measuredBreaks" },
  { path: "src/tui/diff-view.ts", name: "measuredHeights" },
  { path: "src/tui/markdown.ts", name: "fencedLinesRead" },
  // These wait for the Repository view's Code tab (#82) to use them; remove each when it does.
  { path: "src/default-branch.ts", name: "defaultBranchHead" },
  { path: "src/default-branch.ts", name: "readme" },
  // This waits for the Repository view's Files pane (#82) to use it; remove it when it does.
  { path: "src/commit-tree.ts", name: "commitTree" },
  // This waits for the Repository view's Files pane (#82) to use it; remove it when it does.
  { path: "src/file-contents.ts", name: "fileContents" },
];

/** What an export the app never uses is told. */
const UNUSED = "nothing outside the tests uses this export: delete it, or move it to a *-testing.ts module";

/** One module as the unused-export rule reads it. A `*` name stands for every export of a module. */
interface ModuleLinks {
  /** What it declares and exports, but for the names its own code uses. */
  unusedHere: Array<{ name: string; line: number }>;
  /** What it imports, by the module that hands it over. */
  imports: Array<{ path: string; name: string }>;
  /** What it re-exports: the name it gives, and the module and name it comes from. */
  handsOn: Array<{ as: string; path: string; name: string }>;
}

/** Whether an identifier reads the name it spells, rather than declaring it or naming a property. */
const readsName = (node: ts.Identifier): boolean =>
  ts.isShorthandPropertyAssignment(node.parent) || (node.parent as { name?: ts.Node }).name !== node;

/** The names a statement exports by its own `export` keyword, each with the node that declares it. */
const declaredExports = (statement: ts.Statement): Array<{ name: string; node: ts.Node }> => {
  if (!ts.canHaveModifiers(statement)) return [];
  if (!ts.getModifiers(statement)?.some((each) => each.kind === ts.SyntaxKind.ExportKeyword)) return [];
  const nodes = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
  return nodes.flatMap((node) => {
    const name = (node as { name?: ts.Node }).name;
    return name !== undefined && ts.isIdentifier(name) ? [{ name: name.text, node }] : [];
  });
};

const linksOf = (path: string, text: string): ModuleLinks => {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const links: ModuleLinks = { unusedHere: [], imports: [], handsOn: [] };
  /** The repo file a relative specifier names, or null for a package's. */
  const target = (specifier: ts.Node | undefined): string | null =>
    specifier !== undefined && ts.isStringLiteral(specifier) && specifier.text.startsWith(".")
      ? posix.join(posix.dirname(path), specifier.text)
      : null;
  const reads = new Map<string, number[]>();
  const walk = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node) && readsName(node)) reads.set(node.text, [...(reads.get(node.text) ?? []), node.pos]);
    // `import("…")` as a call or in a type hands over the whole module.
    const whole =
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        ? target(node.arguments[0])
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
          ? target(node.argument.literal)
          : null;
    if (whole !== null) links.imports.push({ path: whole, name: "*" });
    ts.forEachChild(node, walk);
  };
  walk(file);
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = target(statement.moduleSpecifier);
      const bindings = statement.importClause?.namedBindings;
      if (from === null || bindings === undefined) continue;
      if (ts.isNamespaceImport(bindings)) links.imports.push({ path: from, name: "*" });
      else for (const each of bindings.elements) links.imports.push({ path: from, name: (each.propertyName ?? each.name).text });
    } else if (ts.isExportDeclaration(statement)) {
      const from = target(statement.moduleSpecifier);
      if (from === null) continue;
      const clause = statement.exportClause;
      if (clause === undefined) links.handsOn.push({ as: "*", path: from, name: "*" });
      else if (ts.isNamespaceExport(clause)) links.handsOn.push({ as: clause.name.text, path: from, name: "*" });
      else for (const each of clause.elements) links.handsOn.push({ as: each.name.text, path: from, name: (each.propertyName ?? each.name).text });
    } else {
      for (const { name, node } of declaredExports(statement)) {
        // A function that calls itself is no use of it.
        if (reads.get(name)?.some((at) => at < node.pos || at >= node.end)) continue;
        links.unusedHere.push({ name, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
      }
    }
  }
  return links;
};

/**
 * The exports no code but a test's uses, across the whole repo: `files` is every module's text by its
 * path. A re-export is no use by itself, so a name only a folder's `index.ts` hands on is unused too.
 * An export its own module uses is let through: the app runs it, and the test reaches it by name.
 */
export const unusedExports = (
  files: ReadonlyMap<string, string>,
  kept: ReadonlyArray<{ path: string; name: string }> = KEPT_FOR_TESTS,
): Array<{ path: string; line: number; message: string }> => {
  const modules = new Map([...files].filter(([path]) => !servesTests(path)).map(([path, text]) => [path, linksOf(path, text)]));
  const used = new Set<string>();
  const use = (path: string, name: string): void => {
    if (used.has(`${path}#${name}`)) return;
    used.add(`${path}#${name}`);
    for (const hand of modules.get(path)?.handsOn ?? []) {
      if (hand.as === "*") use(hand.path, name);
      else if (name === "*" || hand.as === name) use(hand.path, hand.name);
    }
  };
  for (const { imports } of modules.values()) for (const { path, name } of imports) use(path, name);
  const waived = new Set(kept.map(({ path, name }) => `${path}#${name}`));
  const found = [...modules].flatMap(([path, { unusedHere }]) =>
    unusedHere
      .filter(({ name }) => !used.has(`${path}#${name}`) && !used.has(`${path}#*`))
      .filter(({ name }) => !waived.delete(`${path}#${name}`))
      .map(({ name, line }) => ({ path, line, message: `${name}: ${UNUSED}` })),
  );
  // A waiver nothing needs any more hides the next finding of its name.
  const stale = [...waived].map((entry) => ({ path: "scripts/lint.ts", line: 1, message: `remove ${entry} from KEPT_FOR_TESTS: it is used or gone` }));
  return [...found, ...stale];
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
  const files = new Map<string, string>();
  for (const pattern of ["src/**/*.ts", "scripts/**/*.ts", ".claude/skills/**/*.ts"]) {
    for await (const path of new Glob(pattern).scan({ cwd: ".", dot: true })) files.set(path, await Bun.file(path).text());
  }
  for (const found of unusedExports(files)) {
    console.log(`${found.path}:${found.line}: ${found.message}`);
    violations++;
  }
  if (violations) {
    console.log(`lint: ${violations} violation(s)`);
    process.exit(1);
  }
}
