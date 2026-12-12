# Search

Search is a picker, opened from any screen, that finds Items by number, title or GitHub link, and Tracked Repositories by name, among what Forge View already holds. Pull requests come first, then issues, then repositories. A `repo#123` reference or a pasted GitHub link to an untracked repository says it is not tracked and offers to track it.

## Sub-features

- `search.open`: `/` on Home, the Repository view or an Item page opens the picker; `esc` closes it.
- `search.title`: typing part of a title lists the matching Items, with the results count in the box's corner. Each row shows the state icon, `#N`, the title and the age.
- `search.number`: `repo#123` or a GitHub URL offers that exact Item, even one GitHub does not have.
- `search.repo`: a repository name offers the repository under `Tracked Repositories`, with its open PR and issue counts.
- `search.untracked`: a reference to an untracked repository says `owner/name is not a Tracked Repository, so Search has no Items from it.` and offers `Track owner/name` with `enter`. See [tracking](./tracking.md).
- `search.go`: `enter` opens the selected hit; `tab` moves between the query and the results; `↓`/`↑` (or `ctrl-n`/`ctrl-p`) move the selection.

## How to get to it (user POV)

- `/` on any screen.

## Driving it with fvv

Preconditions: the store tracks `prefapp/daggerverse`, and its Items have been fetched (the Repository view lists rows).

- **By title:** `bun run fvv tui keys /`, `bun run fvv tui keys -l "release firestartr-bootstrap 1.5.0"`, `bun run fvv tui wait "results" 60`. Snap: the box says `2 results`, under `Pull requests`, `daggerverse#508` and `daggerverse#488`. `bun run fvv tui keys Enter` opens the first, selected hit; `bun run fvv tui wait "prefapp/daggerverse#" 30`.
- **By number:** `bun run fvv tui keys -l "prefapp/daggerverse#517"` gives `1 result`, the PR, plus the repository hit; `Enter` opens #517.
- **By repository:** `bun run fvv tui keys -l "prefapp/daggerverse"` gives the `Tracked Repositories` hit with `10 open PRs · 26 open issues`; `Enter` opens the Repository view.
- **Untracked reference:** with the repository untracked, `bun run fvv tui keys -l "prefapp/daggerverse#517"` shows the `not tracked` note and the Track offer; `Enter` tracks it and opens its Repository view.
- **Missing Item:** `prefapp/daggerverse#99999` offers `Open prefapp/daggerverse#99999`; `Enter` opens the page, which says `not found`.

## Gotchas

- Search only knows what the store holds. On a fresh store, wait for the repository's first fetch (the corner says `fetched … ago`) before searching, or the results are empty.
- A title can match several Items: #508 and the merged #488 share a title. Read `.num`/`#N` before you assert which one Enter opened. Enter opens the first, selected hit.
- `Enter` on an untracked reference tracks the repository and opens its Repository view, not the Item the reference named.
- `vieitesss/forge-view` has 0 PRs and 0 issues on GitHub, so it cannot seed this journey.
