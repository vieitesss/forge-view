# Search

Search is a picker, opened from any screen, that finds Items by number, title or GitHub link, and Tracked Repositories by name, among what Forge View already holds. Pull requests come first, then issues, then repositories. A `repo#123` reference or a pasted GitHub link to an untracked repository says it is not tracked and offers to track it.

## Sub-features

- `search.open`: the Search button, ⌘K or Ctrl+K on the website, and `/` in the TUI, open the picker. ⌘K again closes it.
- `search.title`: typing part of a title lists the matching Items. Each row shows the state icon, `#N`, the title and the repository.
- `search.number`: `repo#123` or a GitHub URL offers that exact Item.
- `search.repo`: a repository name offers the repository page.
- `search.untracked`: a reference to an untracked repository offers Track. See [tracking](./tracking.md).
- `search.go`: Enter or a click opens the selected hit. ⌘ or Ctrl with Enter or click opens it in a new tab. Arrow keys move the selection.

## How to get to it (user POV)

- Website: the sidebar's **Search ⌘K** button (`#search-open`), or ⌘K / Ctrl+K anywhere.
- TUI: `/` on Home, the Repository view or an Item page.

## Driving it with fvv

Preconditions: the store tracks `prefapp/daggerverse`, and its Items have been fetched (the repository page lists `a.item-ref`).

- **Website (proven):** `E=$(bun run fvv evidence search-opens-item); bun run fvv web .claude/skills/verify-forge-view/specs/search-opens-item.e2e.ts "$E" prefapp/daggerverse`. The spec:
  1. Opens `/repo/prefapp/daggerverse` and reads the first `a.item-ref` title and href.
  2. Taps `#search-open` and fills `#search-input` with that title.
  3. Waits for `#search-results .title` and presses Enter.
  4. Expects the URL to contain the href and `#item-title` to contain the title.

  Screenshots: `01-repo-page`, `02-search-results` (the modal with PR hits), `03-item-page`.
- **Website keyboard:** the same journey with `browser.keyboard.press('Control+k')` in place of the tap. It must open `#search-modal`.
- **TUI (proven):**
  1. Run `bun run fvv tui start prefapp/daggerverse`, `bun run fvv tui wait Home`, `bun run fvv tui keys j`, then `bun run fvv tui wait "j/k move"`.
  2. Run `bun run fvv tui keys /`, then `bun run fvv tui keys -l "release firestartr-bootstrap 1.5.0"`. Snap: the box shows `2 results`, under `Pull requests`, `daggerverse#508`.
  3. Run `bun run fvv tui keys Enter`, then `bun run fvv tui wait "prefapp/daggerverse#"`. Snap: header `Home › #508`.
- **Not found:** type nonsense. `#search-results` stays empty and `#search-hint` explains why.

## Gotchas

- `getByRole('button', 'Search')` matches nothing. The accessible name is `Search ⌘K`.
- Search only knows what the store holds. On a fresh store, open the repository page (or wait for the poller) before searching, or the results are empty.
- A title can match several Items: #508 and the merged #488 share a title. Read `.num` before you assert which one Enter opened. Enter opens the first, selected hit.
- `vieitesss/forge-view` has 0 PRs and 0 issues on GitHub, so it cannot seed this journey.
