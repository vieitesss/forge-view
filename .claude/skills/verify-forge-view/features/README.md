# Forge View verification map

This directory is the maintained source for verifying Forge View's user-facing behavior on its one front end, the terminal UI. Read this index and the matching feature file before you drive. Launch, doctor, evidence and cleanup live in `../SKILL.md`.

## Baseline preconditions

- `bun run fvv doctor` shows no `FAIL`, and `gh` is signed in. Every Item comes from GitHub through `gh`.
- Default seed repository: `prefapp/daggerverse`. It is public, with open and closed PRs and issues, and the owner can read it. As of 2026-12-12, PR #508 is titled `chore(main): release firestartr-bootstrap 1.5.0` and has no changed files, so it cannot seed the Diff tab; PR #517 has 35 files and does.
- Launch: `bun run fvv start [--size COLSxROWS] [--fresh] [owner/name ...]`, then `bun run fvv wait "? help" 30`. `--fresh` runs on a store of the session's own, recreated at each start; without it the TUI runs on the checkout's `.sandbox/` store.
- Never drive `~/.forge-view`. That is the owner's live store.

## Driving conventions

- Wait for a screen's footer text before you send keys. The first key after start puts the front-end warning away if one is up, and moves as it always does.
- Start at `--size 170x40` to drive the two-pane layouts; the Item page and Local branch page draw both columns at every width, while a list still draws its Preview beside it from 100 columns up and `tab` moves the keys between the two.
- A caught-up screen says `fetched … ago` in the corner; `loading…` means the poller is still on GitHub. The first fetch of a repository or Item takes seconds.
- Mutations (track, untrack, pin) change the store. Run them on the sandbox store or the `--fresh` session store, never anywhere else.
- Actions that write to GitHub (Update branch) only run on a PR the owner explicitly offers for the run.
- Two TUIs on one store: the later one starts with `The TUI (pid …) also uses this store: both poll GitHub · any key dismisses`.

## Proof and skip reporting

- Capture before, during and after: `fvv snap` for the screen, `fvv snap --ansi` for anything the colour proves (a focused pane, a band, a pin mark).
- Prove a store mutation through a second read-only view: `FORGE_VIEW_DB=<store> bun src/main.ts list` for the Allowlist, `FORGE_VIEW_DB=<store> bun src/main.ts home` for what Home shows, Pinned Issues included.
- Record which entry point each artifact proves: the key you pressed and the screen it reached.
- If an entry point was not driven, report it as not verified, with the reason. Do not count it as verified through a different path.

## Feature entry contract

Each feature file has an H1, one paragraph, and four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with fvv`, `Gotchas`.

## Features

- [Search](./search.md): the picker that finds Items and repositories on any screen. **Proven 2026-12-12** (TUI).
- [Home](./home.md): In-flight PRs and Pinned Issues across Tracked Repositories, and the two empty states. **Proven 2026-12-12** (TUI).
- [Repository view](./repository-view.md): one Tracked Repository's PRs and Issues, open and closed. **Proven 2026-12-12** (TUI).
- [Item page](./item-page.md): one issue or PR, with Overview, History, Diff and Links. **Proven 2026-12-12** (TUI).
- [Tracking](./tracking.md): adding and removing repositories in the Allowlist from Search, the Repository view and the CLI. **Proven 2026-12-12** (TUI and CLI).
