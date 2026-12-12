# Forge View verification map

This directory is the maintained source for verifying Forge View's user-facing behavior on its two front ends: the website and the TUI. Read this index and the matching feature file before you drive. Launch, doctor, evidence and cleanup live in `../SKILL.md`.

## Baseline preconditions

- `bun run fvv doctor` shows no `FAIL`, and `gh` is signed in. Every Item comes from GitHub through `gh`.
- Default seed repository: `prefapp/daggerverse`. It is public, with open and closed PRs and issues, and the owner can read it. As of 2026-12-09, PR #508 is titled `chore(main): release firestartr-bootstrap 1.5.0`.
- Website, scripted: `bun run fvv web <spec> "$E" prefapp/daggerverse` starts an app on a fresh store that tracks the repository.
- Website live and TUI: `bun run fvv sandbox --fresh prefapp/daggerverse`, then drive the printed URL or run `bun run fvv tui start`.
- Never drive `127.0.0.1:4747` or `~/.forge-view`. That is the owner's instance.

## Driving conventions

- Website: use ids and `data-*` handles from `../SKILL.md`. Accessible names carry shortcut hints: the Search button is named `Search ⌘K`. Prefer `#search-open` over `getByRole('button', 'Search')`.
- Wait for `.skel` to reach a count of 0, or for the element you need. The first fetch of a repository or Item goes to GitHub and takes seconds.
- TUI: wait for a screen's footer text before you send keys. The first key after start may only dismiss the front-end warning.
- Mutations (track, untrack, pin) change the store. Run them on the sandbox or the e2e store, never anywhere else.
- Actions that write to GitHub (Update branch, Copilot review, Agent Panel commands) only run on a PR the owner explicitly offers for the run.

## Proof and skip reporting

- Capture before, during and after: `app.screenshot` in `fvv web`, `fvv tui snap` in the TUI.
- Prove a store mutation through a second read-only view: `FORGE_VIEW_DB=<store> bun src/main.ts list`, or reload and look again.
- Record which entry point each artifact proves: website button, keyboard shortcut or TUI key.
- If an entry point was not driven, report it as not verified, with the reason. Do not count it as verified through a different path.

## Feature entry contract

Each feature file has an H1, one paragraph, and four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with fvv`, `Gotchas`.

## Features

- [Search](./search.md): the picker that finds Items and repositories on any screen, on the website and in the TUI. **Proven 2026-12-09** (web and TUI).
- [Home](./home.md): In-flight PRs and Pinned Issues across Tracked Repositories, and the empty state.
- [Repository view](./repository-view.md): one Tracked Repository's PRs and Issues, open and closed.
- [Item page](./item-page.md): one issue or PR, with Overview, History, Diff, Links, pin, Update branch and Agent Panel.
- [Tracking](./tracking.md): adding and removing repositories in the Allowlist from Search, the not-tracked page, the sidebar, the TUI and the CLI.
