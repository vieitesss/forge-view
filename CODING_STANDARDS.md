# Coding standards

Read at review time. `bun run check` already enforces the mechanical rules (types,
`scripts/lint.ts`, copies of 70 tokens or more via jscpd, tests); these are the judgement calls
it cannot make. Each rule names the review finding that produced it.

## Data from GitHub

- Every GitHub request is for a Tracked Repository. A code path that could reach `gh` for a
  repository outside the Allowlist (a URL parameter, a cross-reference, a search hit) checks
  the Allowlist first.
- A value GitHub leaves out is `null`, never `""` or a placeholder, and every enum from GitHub
  has a rendered fallback for values the code does not know. (An empty author became `""`; an
  unknown review state rendered `undefined`.)
- Parsers of GitHub text match on boundaries: `#12` inside `abc#123` or a URL is not a
  reference. Handle CRLF wherever text is split into lines.

## Web layer

- Input from the URL or a request body is untrusted: malformed input (bad percent-encoding, an
  unknown method, a path with `..`) answers 4xx, never 500 and never a filesystem access.
- Markup goes through the escaping helper; an opt-out wraps only HTML the code built itself or
  rendered from trusted markdown, and the diff says why.
- A new CSS rule wins over the rules it is meant to override: check the cascade against the
  existing selectors for the same elements (`.panel h2` beat `.panel-head h2`).
- Spacing uses the `--space-*` scale. A value off the scale needs a reason in the diff.
- Prose stays at 16px with 1.5 line height. UI text uses Geist and code uses Helix Mono, with
  no font switch.
- An Item's body and its comments render at full height, with no scrollbar of their own inside
  the page, and Home's In-flight PRs carry no Ready-to-merge Mark (ADR 0007).

## TUI

- The Preview header shows `updated` and no checks or behind-base count, and Home keeps its
  `Pinned` label (ADR 0007).
- A change to a screen's layout updates that screen's whole-screen test (the inline snapshot,
  refreshed with `bun test -u`), and a new screen gets one. Review reads the snapshot's diff as
  the screen it draws: a blank row, a cut-off column, or an overlay bleeding into the list is a
  finding. (Blank Preview rows, help-overlay bleed and a truncated Preview all passed substring
  tests.)
- The heavy border marks the box that holds the keys: a floating box that takes the keys (Search,
  the `?` help, the Links list) draws it, and no pane under it does. A new floating box goes
  through the same path, so it cannot leave a pane heavy beneath it.
- A test proves a TUI key through the app's key path and the drawn frame, never by calling a
  screen's `key()` directly or reading its state fields (`.caret`, `.folded`, `.tree.cursor`).
- A change that adds, removes or rewords a key updates the footer, the `?` help and
  `docs/tui-keymap.md` in the same change, including keys only some states show.

## Shape

- One implementation per behaviour: import or export the existing helper instead of writing a
  second copy (three `esc` copies once lived side by side). jscpd catches the large copies; a
  copied closure or table under its threshold is this rule's.
- A rule is asserted in the test file of the module that owns it. A caller's test proves the
  wiring with one case, and does not re-prove the rule's table. (A draft's review flag was
  asserted in `src/marks.test.ts` as well as in the module that owns it, and 11 per-route
  refusals were repeated until one wiring test per route was left.)
- Names follow `GLOSSARY.md`. A new domain concept gets a glossary entry in the same change.
