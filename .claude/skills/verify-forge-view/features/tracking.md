# Tracking

The Allowlist is the owner's set of Tracked Repositories. Only those are fetched or shown. The owner tracks a repository from Search or the CLI, and untracks one with `x` in the Repository view or from the CLI. Untracking forgets everything Forge View holds about that repository: its cached Items, its Pinned Issues, its Links and its fetch errors. The CLI does the same from the shell.

## Sub-features

- `track.search`: a `repo#N` reference or GitHub link to an untracked repository offers `Track owner/name` in Search. `enter` tracks it, fetches its Items and opens its Repository view.
- `track.cli`: `bun src/main.ts track owner/name` adds a repository and prints it. It fails with `owner/name not found, or you have no access` and exit 1 on a repository GitHub does not have.
- `untrack.tui`: `x` in the Repository view asks `Untrack owner/name? y/n`; with Pinned Issues it says what they lose first: `Untrack owner/name? Its 1 Pinned Issue will be deleted. y/n`. `y` untracks, `n` cancels.
- `untrack.cli`: `bun src/main.ts untrack owner/name` removes it and prints `untracked owner/name`.
- `allowlist.cli`: `bun src/main.ts list` prints the Tracked Repositories, one per line and nothing when the Allowlist is empty; `bun src/main.ts home` prints what Home shows from the cache.

## How to get to it (user POV)

- Search's Track offer, with an untracked `owner/name` or `repo#N` reference.
- `x` in the Repository view.
- Shell: `bun src/main.ts track owner/name`, `untrack owner/name`, `list`.

## Driving it with fvv

Preconditions: a store you own — the sandbox store the TUI runs on, or the `--fresh` session store — and a second public repository to add, such as `firestartr-pro/firestartr`. Never run a mutating command without `FORGE_VIEW_DB`.

- **Track from Search:** `bun run fvv tui start --fresh`, then `/`, `bun run fvv tui keys -l "prefapp/daggerverse#517"`, `bun run fvv tui wait "not tracked" 30`. Snap the offer, `bun run fvv tui keys Enter`, and `bun run fvv tui wait "1/2 PRs/Issues" 90`: the Repository view opens, `loading…` first, then its counts.
- **Untrack:** in the Repository view, `bun run fvv tui keys x`, `bun run fvv tui wait "Untrack" 20`; snap the question. Pin an Issue first to see the count: `Untrack prefapp/daggerverse? Its 1 Pinned Issue will be deleted. y/n`. `y` untracks and Home draws `No Tracked Repositories yet` when it was the last one.
- **Side effect:** after a `--fresh` session, read the session's store: `FORGE_VIEW_DB=.verify/stores/<session>.db bun src/main.ts list` must print exactly the expected set, and `home` must show no trace of what was untracked. Save both outputs into `$E`.
- **CLI:** `FORGE_VIEW_DB=<a store of your own> bun src/main.ts track nope/does-not-exist; echo "exit $?"` must print `nope/does-not-exist not found, or you have no access` and exit 1. Capture stdout, stderr and the exit code.

## Gotchas

- Never run the CLI without `FORGE_VIEW_DB`. The default is the owner's `~/.forge-view/forge-view.db`.
- `bun run fvv tui start owner/name` and `bun run sandbox owner/name` track into the sandbox store. That is the launch path, not proof of `track.*`. Prove tracking through the UI or CLI paths above.
- Untracking asks with the count of Pinned Issues and not otherwise: a repository without pins untracks on one keypress with the plain question.
- Untracking the last Tracked Repository leaves Home on `No Tracked Repositories yet`; the screens opened from it are gone with it.
