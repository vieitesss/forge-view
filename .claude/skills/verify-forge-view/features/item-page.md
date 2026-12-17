# Item page

The Item page shows one issue or PR: state badge, reference, title, its flags (review, checks, Copilot's verdict, pin), the body, its History, its Diff (PRs only) and its Links list. It also offers pin (issues) and Update branch (PRs behind their base).

## Sub-features

- `item.header`: a state badge (`open`, `closed` or `merged`), `owner/name#N`, the title, and the trail of screens the page was opened from: `Home › #N`, `Home › owner/name › #N`, or `Home › #508 › #517` when it was opened from another Item.
- `item.flags`: the review decision, the checks (`1/1 checks failing`), Copilot's verdict on a PR, and the Link count (`3 Links`); an Issue adds `pinned on Home` once pinned, and `sub-issue of #N` when its parent is known.
- `item.tabs`: `1 Overview`, `2 History`, `3 Diff` (PRs only) and `4 Files` (PRs only), each pane title numbered and labelled with what it holds (`2 History · 1`, `3 Diff · 35 files`). At 150 columns or wider the page has two columns: the left holds History over Files (History alone on an Issue), the right holds Overview or Diff and its title names both tabs (`1 Overview · 3 Diff`). `1`/`3` switch the right pane and put the keys there without moving the left column; `2`/`4` show and focus the left panes without changing the right pane; `go`/`gd`/`gh`/`gf` do the same. `H` hides or shows History and `F` hides or shows Files (remembered); a hidden pane folds to its title line in place and the other takes the room, and both hidden leaves a one-cell rail (`H`, plus `F` on a PR). Hiding the focused pane hands the keys to the right pane. `tab` / `shift+tab` cycles the drawn panes History, Files and the right pane, skipping hidden ones. Below 150 columns one tab draws at a time as before.
- `item.diff`: the Files tree with each file's `+N −M` and the total, and the diff beside it. `s` toggles split and stacked and remembers it in the store's settings; `w` toggles wrap; `] [` step files, `} {` hunks, `space` folds. On a PR at 150 columns or wider the left column's Files pane draws beside the Overview, and `enter`/`l` on a file opens it in the right Diff with the patch focused; moving in Files leaves the Overview for the Diff. `F` toggles the Files pane, and `< > =` or dragging the divider resizes the left column whenever it shows, remembering the width under `tui.diff.treeWidth` (shared with the Diff tree and the Local branch page's left column). `tab` / `shift+tab` cycles the drawn panes, keeping the patch's keys — `V` to select lines, `c` to write a Note — one press away from the tree.
- `item.history`: the timeline's events, newest first, as a commit with its sha, author and age; `space` folds, `gd` opens a thread in the Diff.
- `item.links`: `L` opens the Links list, titled `Links of owner/name#N` with its count, grouped (`Closing Links`, `Relates to`); `enter`/`l` follows one, `esc` or `L` closes.
- `item.pin`: `p` pins or unpins an Issue; the flags gain `pinned on Home` and Home's Pinned Issues follow.
- `item.update-branch`: `U` on a PR behind its base asks `Update branch? y/n`; `y` merges the base into it. **Writes to GitHub.**
- `item.missing`: an Item GitHub does not have says `not found`, with footer `R reload · ? help · q back`.

## How to get to it (user POV)

- `enter` on a Home or Repository row.
- `enter` on a Search hit.
- `enter` in the Links list.

## Driving it with fvv

Preconditions: `prefapp/daggerverse` is tracked. PR #517 is open with 35 files and 3 Links, and Issue #518 is open, as of 2026-12-12. PR #508 has no changed files, so it draws an empty Diff.

- **Read-only walk, from Search:** `bun run fvv start --size 170x40 prefapp/daggerverse`, then `/`, `bun run fvv keys -l "prefapp/daggerverse#517"`, `bun run fvv keys Enter`. Wait for `Home › ` and snap the Overview: header, flags, the left column's History over Files and the right pane's `1 Overview · 3 Diff`.
- **Left column and panes:** `bun run fvv keys 2`, wait `j k move · d u page` and snap History focused; `bun run fvv keys 4`, snap Files focused; `bun run fvv keys Tab`, snap the right pane focused; `bun run fvv keys H`, snap History folded to its title line (and `H` again to show it); `bun run fvv keys F`, snap Files folded (and `F` again); with both hidden snap the `H`/`F` rail and press `H` to restore the column. `bun run fvv keys -l ">"` twice, snap the left column widened, then `=`, snap it reset.
- **Diff:** `bun run fvv keys 3`, `bun run fvv wait "s split" 60`, snap the Files pane and the diff in the right pane; `bun run fvv keys s`, snap the split view; `bun run fvv keys w` and snap; `bun run fvv keys 4`, `bun run fvv keys Enter` on a file to open it in the Diff at that file.
- **History:** `bun run fvv keys 2`, `bun run fvv wait "j k move · d u page" 60`, snap.
- **Links:** `bun run fvv keys 1`, then `L`; `bun run fvv wait "Links: j k move" 60`, snap, `Escape`.
- **Pin:** from an Issue (an Issue of the Repository view, see [repository-view](./repository-view.md)), `p`, snap the flags saying `pinned on Home`, then `FORGE_VIEW_DB=<store> bun src/main.ts home` lists it.
- **Missing Item:** `/`, `prefapp/daggerverse#99999`, `Enter`: the page says `not found` with footer `R reload · ? help · q back`.

## Gotchas

- The body loads after the header: a snap right after the trail appears may still show `loading…` in the corner. Wait for `fetched … ago` before you judge the body.
- Update branch writes to GitHub. Only drive it on a PR the owner names for the run, and record the GitHub-side result with `gh pr view`.
- The two-column layout starts at 150 columns; below that the page draws one tab at a time and offers no `H`, `F` pane toggles or `< > = width`. The left column's width is the Diff tree's `tui.diff.treeWidth` setting: `=` resets it to its 30% share.
- Split needs room: the diff area must be 120 columns or more, and the tree takes some of them, so at 170 columns the diff starts stacked and `s` splits it. Below 150 columns the page drops `< > = width` and the Diff tree keeps its own `< > =` only while the tree shows.
- An untracked repository never reaches this page: Search says `not tracked` and offers Track instead. So `not found` is the only missing state the TUI draws.
