# Item page

The Item page shows one issue or PR: state badge, reference, title, health (checks, review, branch), the body, its History, its Diff (PRs only) and its Links drawn as a Relation Graph. It also offers pin (issues), Update branch (PRs behind their base), Request Copilot review and the Agent Panel. The TUI has the same page, with tabs `1 Overview  2 History  3 Diff` and a Links list.

## Sub-features

- `item.header`: a state badge (`open`, `closed` or `merged`), `owner/name#N`, and `#item-title`. TUI header: `Home › #N`.
- `item.tabs`: Overview, History and Diff (`a[data-tab=…]`; Diff only on PRs). TUI: `1`, `2`, `3`, with `tab` cycling.
- `item.diff`: stacked or split view (`[data-diff-view="stacked"|"split"]`). TUI: `s` and `t` toggle split and wrap, remembered in the store's settings.
- `item.links`: the Relation Graph (`#graph`) on the website. TUI: `L` opens the Links list.
- `item.pin`: `button[data-pin]` on issues toggles `aria-pressed` and Home's Pinned Issues. TUI: `p`.
- `item.update-branch`: `button[data-update-branch]` merges base into a PR that is behind. TUI: `U`, then `Update branch? y/n`. **Writes to GitHub.**
- `item.copilot`: the `[data-copilot]` control requests a Copilot review. **Writes to GitHub.**
- `item.agent`: the Agent Panel (`#agent-panel`), opened by the Agent button, `\` or ⌘⇧K: a Thread, PR Body Update, Conflict Resolution. Implement opens a Rex terminal. **Runs the real `claude` CLI, and some commands write to GitHub.**
- `item.missing`: an Item that never arrives says `not found`, or `not tracked` for an untracked repository.

## How to get to it (user POV)

- Website: an `a.item-ref` row on Home or the Repository view, a Search hit, a Link in the graph, or the URL `/item/owner/name/N`.
- TUI: `enter` on a Home or Repository row, Enter on a Search hit, or `enter` in the Links list.

## Driving it with fvv

Preconditions: `prefapp/daggerverse` is tracked. PR #508 is open, with 5 Links, as of 2026-12-09.

- **Website read-only:** in a `fvv web` spec, open `/item/prefapp/daggerverse/508`. Wait for `#item-title` and for `.skel` to reach a count of 0, then screenshot. Tap `a[data-tab="diff"]`, wait for `[data-pane="diff"]`, then screenshot. Tap `a[data-tab="history"]` and screenshot.
- **Website pin:** use an issue of `prefapp/daggerverse`, never a PR. Tap `button[data-pin]` and expect `aria-pressed="true"`. Open `/` and expect the issue there. Unpin afterwards inside the same spec, or let the fresh store discard it.
- **TUI:**
  1. Start at 150 columns or wider (`bun run fvv tui start --size 170x40 prefapp/daggerverse`), reach `#508` through Search (see [search](./search.md)) and snap the Overview: both panes show.
  2. Press `3` and snap the Diff. Press `s` and snap the split view.
  3. Press `L` and run `bun run fvv tui wait "Links: j k move"`. Snap, then press `Escape`.
- **Agent Panel views without running an agent:** seed a Thread state with `bun scripts/try-thread.ts <db> owner/name N empty|open|waiting|failed`, as `test/e2e/thread-composer.e2e.ts` does, then open the page.

## Gotchas

- The Item page's body loads after the header: a screenshot right after `#item-title` shows grey skeleton bars. Wait for `.skel` to reach a count of 0 first.
- Update branch, Copilot review and every Agent Panel command act on real GitHub or run a real agent. Only drive them on a PR the owner names for the run, and record the GitHub-side result with `gh pr view`.
- Diff split needs room: it shows at a diff area of 120 columns or more, so the default 120x30 TUI is too narrow for it. Start the TUI wider (`bun run fvv tui start --size 170x40 prefapp/daggerverse`) before you judge split; at 170x40 the tree and the split diff both show.
- The History tab in the TUI is still a placeholder (`History: tui-history draws this tab.`).
