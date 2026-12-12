# Home

Home (`/`) shows every In-flight PR (an open PR the owner authored) and every Pinned Issue, grouped by Tracked Repository. With nothing to show, it says why. The TUI Home shows the same list with a Preview of the focused Item.

## Sub-features

- `home.empty-allowlist`: with no Tracked Repositories, `#home-empty` says `No Tracked Repositories yet`.
- `home.empty-items`: with repositories but nothing in flight, the page says `No In-flight PRs or Pinned Issues in any Tracked Repository.`
- `home.inflight`: the owner's open PRs, listed in `#inflight` as `a.item-ref`.
- `home.pinned`: Pinned Issues, listed under their repository's PRs, each with an **Unpin** button (`button[data-unpin="owner/name#N"]`).
- `home.settle`: skeletons (`.skel`) are replaced once the first GitHub fetch lands.
- `home.tui`: TUI Home, with the list, a Preview box, `enter` to open, `r` for the repository, and `p` to unpin.

## How to get to it (user POV)

- Website: open `/`, click the sidebar's **Home**, press ⌘⇧H / Ctrl+⇧H, or click the **Forge View** brand link.
- TUI: the first screen after start. `q` from deeper screens backs out to it.

## Driving it with fvv

Preconditions: for `home.inflight`, a tracked repository where the signed-in `gh` user has an open PR. For `home.pinned`, an issue pinned first from its Item page. See [item-page](./item-page.md).

- **Empty allowlist:** run `bun run test:e2e` with no `E2E_REPOS`. The committed `test/e2e/home.e2e.ts` asserts `#home-empty`. Or run a `fvv web` spec with no repositories.
- **Settles:** run `E2E_REPOS=prefapp/daggerverse bun run test:e2e test/e2e/home.e2e.ts`. It expects `.skel` to reach a count of 0 within 60 s. Copy `.e2e/results` into your `$E` afterwards, or wrap it as a `fvv web` spec.
- **Pinned round trip:** in a `fvv web` spec:
  1. Open an issue's `/item/…/N` and tap `button[data-pin]`. It turns `aria-pressed="true"`.
  2. Open `/` and expect `a.item-ref[data-gh-item="owner/name#N"]`.
  3. Tap `button[data-unpin="owner/name#N"]` and expect the row to be gone.

  Screenshot each step.
- **TUI:** run `bun run fvv tui start …`, then `bun run fvv tui wait Home`. The empty-items sentence or the list is the proof. Snap it.

## Gotchas

- `prefapp/daggerverse` has no PR authored by the owner, so `home.inflight` shows the empty-items sentence there. To prove In-flight PRs, track a repository where the owner has an open PR (`gh pr list --author @me -R owner/name`), or report the precondition as unmet.
- The TUI's footer shows `The website (pid …) also uses this store … any key dismisses` while a sandbox server runs. The first key only dismisses it.
- The TUI's top-right `loading…` means the poller is still fetching. Wait it out before you judge an empty list.
