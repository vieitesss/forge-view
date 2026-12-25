# Repository view

The Repository view opens on Code: the README of the default branch, drawn as Markdown in one pane under the tabs. The other tabs list one Tracked Repository's pull requests and issues, split into open and closed, with counts per tab and a Preview of the focused Item.

## Sub-features

- `repo.code`: **Code**, the first and default tab (`1 Code`), reads the default branch's README in the background after drawing cached content at once. The corner names the commit on screen before the data age (`main @ abc1234 · fetched 4s ago`), never a newer head whose README has not landed. `j`/`k`, `d`/`u` and `gg`/`G` scroll the README; `w` toggles wrapping (shared with the Overview/Preview); `←`/`→` step sideways while wrapping is off; `o` opens it on GitHub and `y` copies its link. One-line states: `loading…`; a commit with no README; a repository with no commits; a README too large to inline (press `o`); an untracked repository, which makes no request. A failed read keeps the drawn README and says the default branch could not be refreshed, with the reason; a rate limit backs off and starts no read until it clears.
- `repo.tabs`: `1 Code`, `2 PRs` and `3 Issues`, each list tab labelled with its count and the state it shows (`2 PRs · open · 10`, `3 Issues · open · 26`). `gp`/`gi` still open PRs and Issues. On PRs and Issues, `enter` or `l` opens the focused Item and the Preview stands beside the list at 100 columns or wider; `tab`/`shift+tab` moves the keys between the two; below 100 columns the Preview is not drawn.
- `repo.state`: `c` toggles open and closed within the active list tab (`3 Issues · closed · 4`).
- `repo.preview`: the Preview of the focused Item on the PRs and Issues tabs; `J`/`K` and `D`/`U` scroll it, `w` wraps it, and `←`/`→` step its code sideways while wrapping is off.
- `repo.pin`: `p` pins or unpins the focused Issue on the Issues tab; the row gains a pin mark.
- `repo.untrack`: `x` on any tab asks `Untrack owner/name? y/n`, or `Untrack owner/name? Its N Pinned Issue(s) will be deleted. y/n`; `y` untracks and Home takes over. See [tracking](./tracking.md).
- `repo.reload`: `R` re-reads the default branch and the repository. The scroll position is kept when moving between Code, PRs and Issues and back.
- `repo.stack`: `q`, `h` or `esc` backs out to the screen the repository was opened from.

## How to get to it (user POV)

- `r` on a Home row.
- The `Tracked Repositories` hit in `/` Search, and `enter` on a `not tracked` reference, which tracks the repository and opens this view.

## Driving it with fvv

Preconditions: `prefapp/daggerverse` is tracked. As of 2026-12-12 it has 10 open PRs, 9 closed PRs and 26 open issues.

1. `bun run fvv start --size 170x40 prefapp/daggerverse`, dismiss the first key, then `/`, `bun run fvv keys -l "prefapp/daggerverse"`, and `bun run fvv keys Enter` on the `Tracked Repositories` hit.
2. `bun run fvv wait "1/2/3 gp/gi" 60` and snap: the Code tab, the cached README, the commit in the corner and the tab counts.
3. `bun run fvv keys 2` and snap (PRs, list and Preview); `c` and snap (`2 PRs · closed`); `c` back.
4. `bun run fvv keys 3` and snap (Issues); `c` and snap (`3 Issues · closed`); `c` back.
5. `bun run fvv keys 2`, then `bun run fvv keys Enter` on a row: the Item page opens with the repository in its header trail.

## Gotchas

- The tab counts come from GitHub at fetch time and the list follows them. Re-read them rather than hard-coding them in a drive.
- A repository nothing has fetched yet draws `loading…` in the corner and empty tab counts; wait for `fetched … ago` before judging the list.
- Below 100 columns the Preview is not drawn and the list takes the screen, so `tab preview` and `J/K scroll preview` leave the footer with it.
- `p` pins only an Issue: on a PR row it does nothing, and this screen's footer never names it (`?` does).
- The Code tab has no list keys: `c`, `L`, `t`, `p`, `enter` and `tab` are not offered in its `?` or footer. `?` and the footer name only the keys Code answers.
