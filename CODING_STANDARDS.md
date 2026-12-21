# Coding standards

Read at review time. `bun run check` already enforces the mechanical rules (types,
`scripts/lint.ts`, copies of 70 tokens or more via jscpd, 100 in tests, tests); these are the
judgement calls it cannot make. Each rule names the review finding that produced it.

## One-way doors

Review labels these one-way (the `review` skill defines the term):

- A change to the durable store tables or what is written in them: the Allowlist, Pinned Issues,
  Notes, Tracked Clones and settings. GitHub cannot refetch them. The cache tables are two-way.
- A new or changed write to GitHub (ADR 0002).
- A command that could write to a Tracked Clone (ADR 0011).

## Data from GitHub

- Every GitHub request is for a Tracked Repository. A code path that could reach `gh` for a
  repository outside the Allowlist (a pasted link, a cross-reference, a search hit) checks
  the Allowlist first.
- A value GitHub leaves out is `null`, never `""` or a placeholder, and every enum from GitHub
  has a rendered fallback for values the code does not know. (An empty author became `""`; an
  unknown review state rendered `undefined`.)
- Parsers of GitHub text match on boundaries: `#12` inside `abc#123` or a URL is not a
  reference. Handle CRLF wherever text is split into lines.

## Product rules

- Home's In-flight PRs carry no Ready-to-merge Mark (ADR 0007).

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
- A floating box that takes the keys draws itself, dims the panes and holds the keys from one
  answer: its layout function's fit. A box with no room draws nothing, dims nothing and holds no
  keys or footer, so no key acts on something the owner cannot see (`helpBox`, `linksBox`).
- `tab` only switches panes, on every screen; the number keys switch tabs. Where a screen draws one
  pane, `tab` does nothing (the Item page below 150 columns).
- Every row fits its pane at every width the layout allows, below the renderer's 4-cell floor
  too: `markdown.ts` cuts what the renderer lays wider than the pane, and a paint (a tint, a
  gutter) is clipped to the pane. A cut always advances through the text. Tests for a cut sweep
  narrow widths (1 to 8) with an indent beside a wide character. (A code row overflowed a 3-column
  pane, the Diff's number tint blanked the border below 10 columns, and the first narrow cut hung on
  a nested list holding CJK at 3 columns.)
- State held as row indexes (a cursor, a `V` selection) ends or moves whenever the rows under it
  move, by a key or by a fresh read of the data, so it never names rows it no longer covers. Compare
  the row layout before and after, never a list of keys. (A Note's reply written by `fv` pushed a
  selection onto the lines above it, and a key list ended a selection on keys that moved nothing.)
- A box that takes text (Search's query, the Note composer) holds every printable key, `?`, `/`
  and `q` included, before the page or the app sees it. A new one gets the test the existing two
  have: type every printable ASCII key through the app and assert the text holds them all and
  nothing opened. (The composer lost `g`/`1`/`2`/`3` to the Item page, then `?` to the help.)
- Something on screen that leaves on its own (a footer notice, the Copied popup) stamps a
  deadline from the injected Clock and drops out when a draw reads it past that deadline. It
  raises no timer of its own, and a line for work still running carries no deadline.
- A screen reads a remembered store setting (such as `tui.overview.wrap`) when it draws or takes a
  key, never once when it is created: a screen pushed over it can change the setting, and the
  screen under it must show the new choice when it comes back.
- A key that acts on a pane answers only while that pane is drawn, under the same condition that
  draws it: a narrow screen that hides the pane also drops its keys from the footer, the `?` help
  and the key path. (`w` flipped the Preview's wrap setting at 99 columns, where no Preview draws.)
- A test proves a TUI key through the app's key path and the drawn frame, never by calling a
  screen's `key()` directly or reading its state fields (`.caret`, `.folded`, `.tree.cursor`).
- A change that adds, removes or rewords a key updates the footer, the `?` help and
  `docs/tui-keymap.md` in the same change, including keys only some states show.
- A new screen state, floating window or confirm that takes keys gets a row in the state table of
  `src/tui/key-help-parity.test.ts`.

## Shape

- One implementation per behaviour: import or export the existing helper instead of writing a
  second copy (three `esc` copies once lived side by side). jscpd catches the large copies; a
  copied closure or table under its threshold is this rule's.
- A rule is asserted in the test file of the module that owns it. A caller's test proves the
  wiring with one case, and does not re-prove the rule's table. (A draft's review flag was
  asserted in `src/marks.test.ts` as well as in the module that owns it, and 11 per-route
  refusals were repeated until one wiring test per route was left.)
- Every commit passes `bun run check`: a red test is committed together with its fix, never alone
  with `--no-verify`. (Two group 3 Builds committed a red test on its own.)
- Names follow `GLOSSARY.md`. A new domain concept gets a glossary entry in the same change.
- A test that spawns `git` relies on `scripts/test.ts` dropping the caller's `GIT_*` variables,
  and adds no `GIT_*` filter of its own. (Under a pre-commit hook run from a linked worktree, a
  leaked `GIT_DIR` made a fixture's `git init` set `core.bare = true` on the real checkout, and a
  leaked `GIT_INDEX_FILE` committed its staged changes.)
- A test file that needs a real git repository builds one throwaway repository for the file and
  copies it only for a test that changes it. A CLI or TUI test injects a fake or a snapshot instead
  of spawning `git` for each case. (Under load, per-case repositories pushed real-git tests past
  their 5s limit.)
