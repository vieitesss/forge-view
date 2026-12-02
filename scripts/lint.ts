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
    // Spacing that sits on the scale uses its token, so the scale stays the single source.
    files: ["src/web/styles.ts"],
    check: (line) => {
      const hits: string[] = [];
      for (const decl of line.matchAll(/(?<![-\w])(?:margin|padding|gap|row-gap|column-gap)(?:-[a-z]+)?\s*:\s*([^;}]+)/g)) {
        for (const px of (decl[1] ?? "").matchAll(/(?<![\w.-])(\d+)px/g)) {
          const token = SPACE_TOKENS[px[1] ?? ""];
          if (token) hits.push(`${px[1]}px is var(${token})`);
        }
      }
      return hits.length ? `use the spacing token: ${hits.join(", ")}` : null;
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
