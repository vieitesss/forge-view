# Repository view

The Repository view lists one Tracked Repository's pull requests and issues, split into open and closed, with counts per tab and a Preview of the focused Item.

## Sub-features

- `repo.tabs`: `1 PRs` and `2 Issues`, each tab labelled with its count and the state it shows (`1 PRs · open · 10`). Below 150 columns the Preview is a tab and `tab` switches to it.
- `repo.state`: `c` toggles open and closed within the tab (`2 Issues · closed · 4`).
- `repo.open-item`: `enter` opens the focused Item.
- `repo.pin`: `p` pins or unpins the focused Issue; the row gains a pin mark.
- `repo.untrack`: `x` asks `Untrack owner/name? y/n`, or `Untrack owner/name? Its N Pinned Issue(s) will be deleted. y/n`; `y` untracks and Home takes over. See [tracking](./tracking.md).
- `repo.stack`: `q` backs out to the screen the repository was opened from.

## How to get to it (user POV)

- `r` on a Home row.
- The `Tracked Repositories` hit in `/` Search, and `enter` on a `not tracked` reference, which tracks the repository and opens this view.

## Driving it with fvv

Preconditions: `prefapp/daggerverse` is tracked. As of 2026-12-12 it has 10 open PRs, 9 closed PRs and 26 open issues.

1. `bun run fvv tui start --size 170x40 prefapp/daggerverse`, dismiss the first key, then `/`, `bun run fvv tui keys -l "prefapp/daggerverse"`, and `bun run fvv tui keys Enter` on the `Tracked Repositories` hit.
2. `bun run fvv tui wait "1/2 PRs/Issues" 60` and snap: the tab counts, the list and the Preview.
3. `bun run fvv tui keys 2` and snap (issues); `c` and snap (closed); `c` back.
4. `bun run fvv tui keys Enter` on a row: the Item page opens with the repository in its header trail.

## Gotchas

- The tab counts come from GitHub at fetch time and the list follows them. Re-read them rather than hard-coding them in a drive.
- A repository nothing has fetched yet draws `loading…` in the corner and empty tab counts; wait for `fetched … ago` before judging the list.
- Below 150 columns the Preview is a tab, not a pane, and `J/K scroll preview` still shows in the footer.
- `p` pins only an Issue; on a PR row the footer says `p unpin` but there is nothing to pin.
