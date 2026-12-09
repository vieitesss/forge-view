// Repo-specific lint rules that tsc and the tests cannot see. `bun run check` runs it.
// Each rule is a fixed pattern, so a violation is mechanical: fix the line, never the rule.
// Output: one `path:line: message` per violation; exit code 1 when there is any.

import { Glob } from "bun";

type Rule = {
  /** Files the rule reads, as globs relative to the repo root. */
  files: string[];
  /** Files exempt from the rule. */
  skip?: (path: string) => boolean;
  /** Returns a message for a violating line, or null. */
  check: (line: string) => string | null;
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

const rules: Rule[] = [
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

let violations = 0;
for (const rule of rules) {
  for (const pattern of rule.files) {
    for await (const path of new Glob(pattern).scan(".")) {
      if (rule.skip?.(path)) continue;
      const lines = (await Bun.file(path).text()).split("\n");
      lines.forEach((line, index) => {
        const message = rule.check(line);
        if (message) {
          console.log(`${path}:${index + 1}: ${message}`);
          violations++;
        }
      });
    }
  }
}
if (violations) {
  console.log(`lint: ${violations} violation(s)`);
  process.exit(1);
}
