// Repo-specific lint rules that tsc and the tests cannot see. `bun run check` runs it.
// Each rule is a fixed pattern, so a violation is mechanical: fix the line, never the rule.
// Output: one `path:line: message` per violation; exit code 1 when there is any.

import { Glob } from "bun";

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

const SPACE_TOKENS: Record<string, string> = {
  "2": "--space-1",
  "4": "--space-2",
  "8": "--space-3",
  "12": "--space-4",
  "16": "--space-5",
  "24": "--space-6",
  "32": "--space-7",
};

// Spacing the scale cannot express, kept on purpose. An entry needs its reason on the line.
const SPACE_ALLOWED: Record<string, string> = {
  "1": "hairline",
  "-1": "hairline",
  "80": "main.shell's bottom padding",
};

// The whole-page reloads that stay. A reload throws away scroll, selection and anything half-typed,
// so agent work updates the Agent Panel in place (docs/adr/0004-agent-panel-updates-in-place.md).
// A file with a reason goes here, its reason on the line; any other reload is a fix, not an entry.
const RELOAD_ALLOWED: Record<string, string> = {
  "src/web/client/reload.ts": "the Boot Id reload: a restarted server may serve a new app.js",
  "src/web/client/branch.ts": "Update branch: the PR's head moved",
};

/** What a timing line is told instead: the counter pattern, and the fake Clock that owns the waits. */
const TIMED =
  "count the work instead of timing it (measuredBreaks() in src/tui/diff-view.ts, the probe count in src/web/thread.test.ts)";
const SLEPT =
  "await the event or advance the fake Clock (src/web/server.test.ts) instead of sleeping; the work a test claims is fast is counted (measuredBreaks() in src/tui/diff-view.ts)";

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
    line: 'setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);',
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
 * The website and the TUI are two front ends over one core: a patch is read through `src/diff.ts` and
 * painted through `src/diff-ink.ts`, so nothing under `src/web` reaches into `src/tui`. The reach goes
 * one way only, and this rule holds it: an import is the whole of the edge.
 */
export const seamRule: Rule = {
  files: ["src/web/**/*.ts"],
  check: (line) =>
    /\bfrom\s*["'][^"']*\/tui\/|\bimport\s*\(\s*["'][^"']*\/tui\/|\bimport\s+["'][^"']*\/tui\//.test(line)
      ? "the website reads a patch through src/diff.ts, never the TUI: nothing under src/web imports from src/tui"
      : null,
};

/**
 * A re-export hands a name on without owning it, so a caller imports a name from a module that does
 * not define it and the two drift apart. A folder's `index.ts` is the one file that may, because it
 * is the module callers import the folder through; every other file exports what it declares.
 */
const RE_EXPORT = "a re-export belongs in the folder's index.ts: import the name from the module that owns it";

// Modules whose re-exports are the point, kept on purpose: each one's callers cannot reach the owner.
// An entry names the file and carries its reason; a file goes here instead of being fixed.
const RE_EXPORT_ALLOWED: Record<string, string> = {};

/** The module specifier a re-export reads from: `export * from`, `export * as ns from`, `export type {…} from`. */
const RE_EXPORTS_FROM = /^(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s+from\s*["']/;

/** The name a binding of an import clause gives the module: `A`, `A as B`, `* as B`, `type A`. */
const boundName = (entry: string): string => {
  const bare = entry.replace(/^\s*type\s+/, "").trim();
  return (/\bas\s+([A-Za-z_$][\w$]*)$/.exec(bare)?.[1] ?? bare).trim();
};

/** The local name an export entry hands on: the one before `as`, which is the one that was imported. */
const exportedLocal = (entry: string): string =>
  /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)/.exec(entry)?.[1] ?? "";

/**
 * The text with block comments and template strings blanked, their newlines kept so lines still
 * count. Export text a comment or a template holds is prose, not a statement the module makes.
 */
const codeOnly = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`/g, (found) => found.replace(/[^\n]/g, " "));

/** The names a module imports, which `export { name }` would hand straight on. */
const importedNames = (text: string): Set<string> => {
  const names = new Set<string>();
  // A clause carries no quote before its specifier, so a side-effect `import "./x.ts"` matches none.
  for (const match of text.matchAll(/^[ \t]*import\s+(?!\()([^;"']*?)\s+from\s+["'][^"']+["']/gm)) {
    const clause = (match[1] ?? "").replace(/^\s*type\s+/, "");
    // The braces and the default binding are both bindings; `* as B` keeps the name after its `as`.
    for (const entry of clause.replace(/\{([^}]*)\}/g, ",$1,").split(",")) {
      const name = boundName(entry);
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  return names;
};

/** The lines a module re-exports on: `export … from`, and `export { name }` of a name it imports. */
export const reExportedLines = (text: string): number[] => {
  const imported = importedNames(text);
  const code = codeOnly(text);
  const lines: number[] = [];
  for (const match of code.matchAll(/^[ \t]*export\s+([^;]*);/gm)) {
    const clause = (match[1] ?? "").trim();
    const braced = /^(?:type\s+)?\{([^}]*)\}/.exec(clause)?.[1];
    const reExports =
      RE_EXPORTS_FROM.test(clause) ||
      (braced !== undefined && braced.split(",").some((entry) => imported.has(exportedLocal(entry))));
    if (reExports) lines.push(code.slice(0, match.index).split("\n").length);
  }
  return lines;
};

/** `src/search-index.ts` is not an index.ts: the name is the whole file name of a folder's barrel. */
export const reExportRule: Rule = {
  files: ["src/**/*.ts", "scripts/**/*.ts"],
  skip: (path) => /(?:^|\/)index\.ts$/.test(path) || path in RE_EXPORT_ALLOWED,
  scan: (text) => reExportedLines(text).map((line) => ({ line, message: RE_EXPORT })),
};

const rules: Rule[] = [
  timingRule,
  seamRule,
  reExportRule,
  {
    // Server code reads time through the injected Clock so tests can fake it.
    // Browser bundles (src/web/client, the review overlay) have no Clock.
    files: ["src/**/*.ts"],
    skip: (path) =>
      path === "src/clock.ts" ||
      path.endsWith(".test.ts") ||
      path.startsWith("src/web/client/") ||
      path === "src/review/overlay.ts",
    check: (line) =>
      /\bDate\.now\(|\bnew Date\(\s*\)/.test(line)
        ? "read the time through the injected Clock (src/clock.ts), not Date.now() or new Date()"
        : null,
  },
  {
    // Markup goes through the `html` template (src/web/html.ts), which owns the only escaper.
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    skip: (path) => path === "src/web/html.ts",
    check: (line) =>
      /\b(function|const|let)\s+(esc|escape|escapeHtml)\b/.test(line) || /\.replace\([^)]*&amp;/.test(line)
        ? "escape markup with the html template from src/web/html.ts, not a local escaper"
        : null,
  },
  {
    // The Agent Panel updates in place, so a page reload is the exception, not the way to show what
    // an agent did. ADR 0004 has the reason the two allowed files are allowed.
    files: ["src/web/client/**/*.ts"],
    skip: (path) => path.endsWith(".test.ts") || path in RELOAD_ALLOWED,
    check: (line) =>
      /location\.reload\(/.test(line)
        ? "swap the Agent Panel in place (src/web/client/thread.ts, docs/adr/0004-agent-panel-updates-in-place.md) instead of reloading the page"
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
  {
    // Spacing — margins, padding, gaps and pins — uses the scale, so the scale stays the single
    // source: an on-scale value is its token, and anything else is allowed above or a fix.
    files: ["src/web/styles.ts"],
    check: (line) => {
      const hits: string[] = [];
      for (const decl of line.matchAll(
        /(?<![-\w])(?:margin|padding|gap|row-gap|column-gap|inset|top|left|right|bottom)(?:-[a-z]+)?\s*:\s*([^;}]+)/g,
      )) {
        for (const px of (decl[1] ?? "").matchAll(/(?<![\w.])(-?\d+)px/g)) {
          const value = px[1] ?? "";
          if (value in SPACE_ALLOWED) continue;
          const token = SPACE_TOKENS[String(Math.abs(Number(value)))];
          if (!token) hits.push(`${value}px is off the scale (2, 4, 8, 12, 16, 24, 32)`);
          else if (value.startsWith("-")) hits.push(`${value}px is calc(-1 * var(${token}))`);
          else hits.push(`${value}px is var(${token})`);
        }
      }
      return hits.length ? `use the spacing scale: ${hits.join(", ")}` : null;
    },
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
