# Tracking

The Allowlist is the owner's set of Tracked Repositories. Only those are fetched or shown. The owner tracks a repository from Search or from its not-tracked page, and untracks one from its sidebar entry (website) or with `x` (TUI). Untracking stops its Agent Sessions and forgets everything held about it. The CLI does the same from the shell.

## Sub-features

- `track.search`: a `repo#N` reference or GitHub link to an untracked repository offers Track in Search. Enter tracks it and opens the page.
- `track.page`: `/repo/owner/name` for an untracked repository shows `button[data-track="owner/name"]`. `/item/owner/name/N` also carries `data-track-number`.
- `untrack.sidebar`: right-click a sidebar entry (`a[data-sidebar-repo]`) to get a one-item menu, **Untrack**. A repository with Pinned Issues or Agent Sessions asks first in a dialog (`Untrack owner/name?`, with **Untrack** and **Cancel**).
- `untrack.tui`: `x` in the Repository view, then answer `y`.
- `allowlist.cli`: `bun src/main.ts track owner/name`, `untrack owner/name` and `list`. These print and exit. Track fails on a repository GitHub does not have.

## How to get to it (user POV)

- Website: Search, the not-tracked page, or the sidebar's right-click menu.
- TUI: Search's Track offer, or `x` in the Repository view.
- Shell: `just track owner/name` or `bun src/main.ts track owner/name`.

## Driving it with fvv

Preconditions: a store you own (the sandbox started by `fvv sandbox`, or the `fvv web` store), and a second public repository to add, such as `firestartr-pro/firestartr`.

- **Website, track from the page:** in a `fvv web` spec started with `prefapp/daggerverse`:
  1. Open `/repo/firestartr-pro/firestartr` and screenshot the not-tracked page.
  2. Tap `button[data-track="firestartr-pro/firestartr"]`.
  3. Expect `a[data-sidebar-repo="firestartr-pro/firestartr"]` and `a.item-ref` rows, then screenshot.
- **Website, untrack:** right-click the sidebar entry with `browser.mouse` or a `contextmenu` dispatch, screenshot the menu, and tap **Untrack**. Expect the entry to be gone. Add a second repository first and untrack that one, not the first. Check the first is still there.
- **Side effect:** after a sandbox run, `FORGE_VIEW_DB=.sandbox/forge-view.db bun src/main.ts list` must list exactly the expected set. Save that output into `$E`.
- **CLI:** `FORGE_VIEW_DB=.sandbox/forge-view.db bun src/main.ts track nope/does-not-exist; echo "exit $?"` must fail with exit 1 and a message. Capture stdout, stderr and the exit code.

## Gotchas

- Never run the CLI without `FORGE_VIEW_DB`. The default is the owner's `~/.forge-view/forge-view.db`.
- `bun run fvv sandbox owner/name` and `bun run fvv tui start owner/name` track into the sandbox store. That is the launch path, not proof of `track.*`. Prove tracking through the UI paths above.
- Untracking a repository with Pinned Issues or Agent Sessions shows a confirm dialog, and without them it does not. Know which case your store is in.
