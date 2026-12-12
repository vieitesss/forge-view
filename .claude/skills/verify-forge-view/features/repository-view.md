# Repository view

The Repository view lists one Tracked Repository's pull requests and issues, split into open and closed, with counts. Each row opens its Item page. On the website it is `/repo/owner/name`. In the TUI it is a screen with a PRs tab, an Issues tab and a Preview.

## Sub-features

- `repo.tabs`: **Pull requests (N)** and **Issues (N)** tabs (`a[data-tab="prs"]`, `a[data-tab="issues"]`). TUI: `1` and `2`.
- `repo.state`: **N Open** and **N Closed** toggles within a tab (`[data-list="open"]`, `[data-list="closed"]`). TUI: `c`.
- `repo.open-item`: a row (`a.item-ref`) opens `/item/owner/name/N`. TUI: `enter`.
- `repo.pin`: TUI `p` pins or unpins the focused issue.
- `repo.untrack`: TUI `x` asks, then untracks. On the website, untracking is in the sidebar's right-click menu. See [tracking](./tracking.md).
- `repo.not-tracked`: an untracked `owner/name` shows a not-tracked page with **Track**.

## How to get to it (user POV)

- Website: a sidebar entry (`a[data-sidebar-repo="owner/name"]`), a repository hit in Search, or the URL.
- TUI: `r` on a Home row, or a repository hit in `/` Search.

## Driving it with fvv

Preconditions: `prefapp/daggerverse` is tracked. As of 2026-12-09 it has 9 open PRs, 9 closed PRs and 25 issues.

- **Website lists:** in a `fvv web` spec, open `/repo/prefapp/daggerverse` and wait for `a.item-ref` (attached, up to 60 s). Screenshot. Tap `a[data-tab="issues"]` and screenshot. Tap the Closed toggle and screenshot. Assert that the tab labels' counts match the rows shown.
- **Website open:** tap a non-first `a.item-ref`, then expect `#item-title` to equal that row's text.
- **TUI:**
  1. From Home, press `/`, type `daggerverse`, and press Enter on the repository hit. Or press `r` on a Home row.
  2. Run `bun run fvv tui wait "1/2 PRs/Issues"` and snap.
  3. Press `2` and snap (issues). Press `c` and snap (closed).

## Gotchas

- Panes not shown are still in the DOM. Wait for `state: 'attached'`, or scope to the visible `[data-pane]`.
- The tab counts come from GitHub at fetch time. Re-read them rather than hard-coding them in a spec.
- In the TUI, `p` is pin/unpin. Its help says `p` also switches to PRs in a half chord. Prefer `1`/`2` for tabs.
