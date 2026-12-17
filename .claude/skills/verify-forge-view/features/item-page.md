# Item page

The Item page shows one issue or PR: state badge, reference, title, its flags (review, checks, Copilot's verdict, pin), the body, its History, its Diff (PRs only) and its Links list. It also offers pin (issues) and Update branch (PRs behind their base).

## Sub-features

- `item.header`: a state badge (`open`, `closed` or `merged`), `owner/name#N`, the title, and the trail of screens the page was opened from: `Home › #N`, `Home › owner/name › #N`, or `Home › #508 › #517` when it was opened from another Item.
- `item.flags`: the review decision, the checks (`1/1 checks failing`), Copilot's verdict on a PR, and the Link count (`3 Links`); an Issue adds `pinned on Home` once pinned, and `sub-issue of #N` when its parent is known.
- `item.tabs`: `1 Overview`, `2 History`, `3 Diff` (PRs only) and `4 Files` (PRs only), each tab labelled with what it holds (`2 History · 1`, `3 Diff · 35 files`). At 150 columns or wider the Overview draws both panes and `tab` / `shift+tab` moves between them; below that it is one tab at a time. The Diff opens with the patch focused (`3`/`gd`), and `4`/`gf` focuses the Files tree, revealing it when hidden.
- `item.diff`: the Files tree with each file's `+N −M` and the total, and the diff beside it. `s` toggles split and stacked and remembers it in the store's settings; `w` toggles wrap; `F` toggles the Files tree; `] [` step files, `} {` hunks, `space` folds. `tab` / `shift+tab` cycles the panes Files, Diff and History when the Diff is open (skipping hidden panes), keeping the patch's keys — `V` to select lines, `c` to write a Note — one press away from the tree.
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

- **Read-only walk, from Search:** `bun run fvv start --size 170x40 prefapp/daggerverse`, then `/`, `bun run fvv keys -l "prefapp/daggerverse#517"`, `bun run fvv keys Enter`. Wait for `Home › ` and snap the Overview: header, flags, tabs and both panes.
- **Diff:** `bun run fvv keys 3`, `bun run fvv wait "s split" 60`, snap the Files tree and the diff; `bun run fvv keys s`, snap the split view; `bun run fvv keys w` and snap.
- **History:** `bun run fvv keys 2`, `bun run fvv wait "j k move · d u page" 60`, snap.
- **Links:** `bun run fvv keys 1`, then `L`; `bun run fvv wait "Links: j k move" 60`, snap, `Escape`.
- **Pin:** from an Issue (an Issue of the Repository view, see [repository-view](./repository-view.md)), `p`, snap the flags saying `pinned on Home`, then `FORGE_VIEW_DB=<store> bun src/main.ts home` lists it.
- **Missing Item:** `/`, `prefapp/daggerverse#99999`, `Enter`: the page says `not found` with footer `R reload · ? help · q back`.

## Gotchas

- The body loads after the header: a snap right after the trail appears may still show `loading…` in the corner. Wait for `fetched … ago` before you judge the body.
- Update branch writes to GitHub. Only drive it on a PR the owner names for the run, and record the GitHub-side result with `gh pr view`.
- Split needs room: the diff area must be 120 columns or more, and the tree takes some of them, so at 170 columns the diff starts stacked and `s` splits it. Below 150 columns the page drops `< > = split` altogether.
- An untracked repository never reaches this page: Search says `not tracked` and offers Track instead. So `not found` is the only missing state the TUI draws.
