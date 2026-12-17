# Home

Home is the first screen: every In-flight PR (an open PR the owner authored) and every Pinned Issue, grouped by Tracked Repository, with a Preview of the focused Item. With nothing to show it says why, and which key fixes it.

## Sub-features

- `home.empty-allowlist`: with no Tracked Repositories the body says `No Tracked Repositories yet`, under it `Track a GitHub repository to see your PRs and pinned Issues here.`
- `home.empty-items`: with repositories but nothing in flight, the body says `Nothing on Home yet`, under it a line that names `/` as the way to Search.
- `home.inflight`: the owner's open PRs, under their repository's header, each row `#N title`, then the author and the age.
- `home.pinned`: a repository's Pinned Issues sit under a `Pinned` heading below its PRs; `p` on the focused row unpins it.
- `home.settle`: the corner ages what the screen shows (`fetched … ago`) and says `loading…` while the poller is still fetching; a repository nothing has fetched yet is drawn with a `loading` row.
- `home.preview`: the Preview of the focused Item, which stands beside the list at 100 columns or wider, and `tab` / `shift+tab` moves the keys between the two; below 100 columns it is not drawn and the list takes the screen. It counts the repository's `open PRs`, `In-flight PRs`, `open Issues` and `Pinned Issue(s)`.
- `home.keys`: `enter` opens the Item, `L` its Links, `r` its repository, `p` unpins, `o`/`y` open or copy its link, `R` reloads, `/` searches, `?` helps, `q` quits.

## How to get to it (user POV)

- The first screen after start.
- `q` from deeper screens backs out to it.

## Driving it with fvv

Preconditions: a store with at least one Tracked Repository. For `home.inflight`, a repository where the signed-in `gh` user has an open PR; `firestartr-pro/docs-private` has two as of 2026-12-12, and `prefapp/daggerverse` has none, so there Home shows `Nothing on Home yet`. For `home.pinned`, an Issue pinned first from its Item page. See [item-page](./item-page.md).

- **Empty Allowlist:** `bun run fvv start --fresh`, then `bun run fvv wait "No Tracked Repositories yet" 30`. Snap it.
- **Empty items:** `bun run fvv start --fresh prefapp/daggerverse`, then `bun run fvv wait "Nothing on Home yet" 90` (the first fetch goes to GitHub), then `bun run fvv keys j` and `bun run fvv wait "? help" 30`. Snap it.
- **In-flight PRs:** from a store that tracks such a repository — the sandbox store does, when it holds `firestartr-pro/docs-private` — `bun run fvv start`, then `bun run fvv wait "In-flight" 90` is not enough: wait for the repository's header, or snap Home once the corner says `fetched`. Snap the list and the Preview.
- **Pinned round trip:**
  1. Reach an Issue (see [repository-view](./repository-view.md)), press `p`: the Item's flags gain `pinned on Home`, and the store's `pin` table gains the row.
  2. `q` back to Home and wait for the `Pinned` heading; `FORGE_VIEW_DB=<store> bun src/main.ts home` lists the Issue too.
  3. Press `j` to focus the pinned row (the first focus is the repository header) and `p`: the row goes and Home says `Nothing on Home yet` again.

## Gotchas

- `prefapp/daggerverse` has no PR authored by the owner, so `home.inflight` shows the empty-items sentence there. To prove In-flight PRs, track a repository where the owner has an open PR (`gh pr list --author @me -R owner/name`), or report the precondition as unmet.
- The TUI shows `The TUI (pid …) also uses this store: both poll GitHub · any key dismisses` while another TUI runs on the same store. The first key dismisses it and still does its job.
- The top-right `loading…` means the poller is still fetching. Wait it out before you judge an empty list.
- Home's first focus is a repository header, not a row: `p` there does nothing. Move with `j` to the Item you mean.
- Below 100 columns the Preview is not drawn and the list takes the screen, so `tab preview` and `J/K scroll preview` leave the footer with it.
