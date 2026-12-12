---
name: verify-forge-view
description: Launch, drive and prove Forge View, the local GitHub issues/PR viewer, through its two front ends, the website (browser via the e2e runner or e2e MCP) and the TUI (tmux), on private instances with real GitHub data. Use to confirm a change works in the real app, to capture screenshots or terminal transcripts as proof, or before claiming a UI/TUI feature is done.
---

# Verify Forge View

Forge View is a Bun app with two front ends over one SQLite store:

- **Website** (primary): `bun src/main.ts` serves it on `127.0.0.1:$PORT`.
- **TUI**: `bun src/main.ts tui` draws it in the terminal.
- **Allowlist CLI**: `bun src/main.ts track|untrack|list` (secondary; prints and exits).

All data comes from GitHub through the signed-in `gh` CLI. There are no fixtures or seed scripts for Items: the seed is "track a real repository".

**Never touch the owner's live instance**: the server on `127.0.0.1:4747` and the store `~/.forge-view/`. Do not drive it, restart it, or point `FORGE_VIEW_DB` at it. `just preview` kills whatever holds `$PORT`, so never run it.

Run every command below from the checkout or worktree under review: the helper resolves the git work tree root from `$PWD` and drives that worktree's code, sandbox, and `.verify/` directory. When `$PWD` is outside a git work tree, it falls back to the main checkout.

Plain `fv` on PATH is the owner's live app. Never run it; use `bun run fvv`.

The helper is the `fvv` package script, the tracked file `.claude/skills/verify-forge-view/bin/fvv`, so every checkout and worktree carries it. Run it as `bun run fvv <args>`, from any directory in the checkout; this skill writes `fvv` for short, and its copyable blocks spell out `bun run fvv`.

## Launch

There are two private instances. Pick by lane:

| Lane | Instance | Store | Who starts and stops it |
| --- | --- | --- | --- |
| Scripted browser proof (default) | `fvv web` → `bunx e2e run` → `bun src/main.ts` on a free port | `.e2e/store/forge-view.db`, wiped at each run | the e2e runner, per run |
| Live browser poking, TUI | `fvv sandbox` → `bun run sandbox` on an OS-picked port | `.sandbox/forge-view.db` | you, via `fvv sandbox` / `fvv cleanup` |

**Scripted browser lane.** No separate launch. `fvv web` stages your spec, runs it, and tears the app down. The run starts from an empty store, tracks the `owner/name` list you pass, then starts the app. Ready means the spec's own waits pass. See Drive.

**Sandbox (live and TUI lanes).**

```sh
bun run fvv sandbox --fresh prefapp/daggerverse  # empty store, track the repo, start the server, print URL
```

- **Ready** when it prints `http://127.0.0.1:<port>`. The launcher waits for `Forge View on http://…` in `.sandbox/server.log`. Then run `fvv doctor`: it must show `sandbox pid … owns …` and `answers …/api/boot`.
- **Usable** means the repository page lists Items. The first GitHub fetch takes several seconds, and skeletons (`.skel`) stand until it lands.
- Without `--fresh`, `fvv sandbox` reuses the running sandbox and only tracks the repositories you name.
- There is **one sandbox per checkout**. If doctor shows a sandbox that you did not start, another agent owns it. Do not use `--fresh` on it (`fvv sandbox` refuses) and do not stop it. Use the scripted lane instead, or work in a separate git worktree.
- A worktree starts without a store. `fvv sandbox` (without `--fresh`) and `fvv tui start` copy the main checkout's `.sandbox/forge-view.db` into it once, through SQLite's own `.backup`, and print `copied .sandbox/forge-view.db from <main checkout>`. `--fresh` skips the copy; `fvv tui start --fresh` runs on `.verify/stores/<session>.db`, recreated on each start. `~/.forge-view` is never read or copied.
- Inside Rex, the sandbox also opens a minimized floating pane that tails the log. `fvv cleanup` closes it.
- Review overlay: `fvv sandbox --review owner/name`. Any flag restarts the sandbox.

**Teardown:** `fvv cleanup`. See Cleanup.

## Doctor

```sh
bun run fvv doctor
```

This is read-only. It checks bun, tmux, `gh` sign-in (without it every fetch fails), the checkout revision and any uncommitted `src/` changes, and `node_modules`. If the sandbox is up, it also checks that the sandbox pid owns the URL's port, that `/api/boot` answers, that the server log has no startup error, and which repositories the sandbox store tracks. It reports the fvv TUI session (`$FVV_SESSION`) and its socket — a session still up is a `WARN`, since it is a leftover unless you started it — any spec left staged by a crash, and whether the owner's `:4747` instance is up. Any `FAIL` line means the instance is not worth driving: fix it or relaunch. Exit code 1 on any `FAIL`.

The app runs from source, so there is no build step. The "right version" is the checkout revision that doctor prints. A server started before your edit is still serving the old code: relaunch with `fvv sandbox --fresh …`.

## Selftest

```sh
bun run fvv selftest
```

Run it once per session, before the first verify Review, from the checkout or worktree under review. It proves this skill still drives the app, in four steps that each print `PASS` or `FAIL`:

1. `fvv doctor` with no `FAIL`.
2. One scripted website snap: `fvv web` with `specs/app-renders.e2e.ts`.
3. One TUI snap: `fvv tui start`, wait for Home, then `fvv tui snap <evidence-dir>/tui-home.txt`.
4. Teardown: no fvv TUI session left.

It drives only repositories the sandbox store already tracks, so it never tracks or fetches a new one and never grows the Allowlist. Evidence (the screenshot, the TUI screen, both logs) lands in `.verify/<stamp>-selftest/`. An interrupted run tears down what it started — the TUI session, the staged spec, and the sandbox only if it started one — so Ctrl-C leaves nothing behind. It exits 1 on any `FAIL`: the skill has drifted from the app, so report the failing step and open a `/maintain-verification-skill` item rather than driving with a recipe that no longer works.

## Drive

### Website, scripted (proof of record)

1. Write a scratch spec under `.verify/specs/<name>.e2e.ts`. That directory is gitignored. Never write it under `test/e2e/`, which is the committed suite.
2. Make an evidence dir, then run the spec:

   ```sh
   E=$(bun run fvv evidence <slug>)
   bun run fvv web .verify/specs/<name>.e2e.ts "$E" prefapp/daggerverse
   ```

`fvv web` copies the spec into `test/e2e/verify/` (gitignored) only for the run, so it can use the repo's `e2e.config.ts`. It runs `bunx e2e run` with `--retries 0` and writes results to `$E/e2e`. Afterwards it removes the staged copy and copies the spec and the app log into `$E`. It exits with the run's exit code.

Spec skeleton, proven by `.claude/skills/verify-forge-view/specs/search-opens-item.e2e.ts`:

```ts
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
const repo = (process.env.E2E_REPOS ?? '').split(',')[0]?.trim();

test('…one behavior…', async ({ app, browser }) => {
  test.skip(!repo, 'E2E_REPOS names no repository');
  await app.open(`/repo/${repo}`);
  await browser.locator('a.item-ref').first().waitFor({ state: 'attached', timeout: 60_000 }); // first fetch hits GitHub
  await app.screenshot('01-before');           // → $E/e2e/results/<test>/attempt-1/screenshots/
  // …act through the UI…
  await app.screenshot('02-after');
  await expect(browser.locator('#item-title')).toContainText('…');   // asserts at the end
});
```

Read `.claude/skills/e2e/SKILL.md` before writing a spec. For the locator and browser API, see `node_modules/e2e/docs/reference/web.mdx`. Use `browser.locator(...).tap()`, `.fill()`, `browser.keyboard.press()`, `browser.waitForURL()`, and `browser.url()`.

Stable handles, from `src/web/*.ts`. The feature files list more.

| Where | Handle |
| --- | --- |
| Any page | sidebar `#sidebar`, Search button `#search-open`, sidebar entry `a[data-sidebar-repo="owner/name"]`, main `#main` |
| Search | `#search-modal`, `#search-input`, results `#search-results` (each row has `.num`, `.title`, `.repo`), `#search-hint` |
| Home `/` | `#inflight`, empty state `#home-empty`, loading `.skel`, Item links `a.item-ref[data-gh-item="owner/name#N"]`, `button[data-unpin]` |
| Repository `/repo/owner/name` | `#repo-page`, tabs `a[data-tab="prs"]` and `a[data-tab="issues"]`, panes `[data-pane=…]`, lists `[data-list="open"]` and `[data-list="closed"]`, Item links `a.item-ref` |
| Item `/item/owner/name/N` | `#item-page`, `#item-title`, `#item-meta`, `#item-health`, tabs `a[data-tab="overview"]`, `a[data-tab="history"]`, `a[data-tab="diff"]` (PRs only), `#graph`, `button[data-pin]` (aria-pressed), `button[data-update-branch]`, `[data-copilot]`, `#agent-panel` |
| Not-tracked page | `button[data-track="owner/name"]` |

Keyboard paths: ⌘K / Ctrl+K toggles Search. ⌘⇧H / Ctrl+⇧H goes Home. `\` or ⌘⇧K folds the Agent Panel.

### Website, live (exploration, quick look)

Use the e2e MCP server (`.mcp.json` → `bunx e2e mcp`). It loads this repo's `e2e.config.ts`, so `open_session` takes **no `engine` and no `app`**: with the config present that form is refused (`INVALID_ARGUMENT: open_session: engine opens a session where there is no config file, and …/e2e.config.ts exists`). Name the page with `path` instead:

```
open_session {path: "/repo/owner/name"}     # the config's own app, on an OS-picked port
call {tool: "observe"}                       # accessibility tree; then act, screenshot
call {tool: "run_code", args: {code: "return await browser.locator('a.item-ref').count()"}}
close_session
```

- The session's app is the config's `bun src/main.ts`, started fresh: an OS-picked port, the store under `.e2e/`, and its own log in `.e2e/logs/app.log` — never the sandbox's `.sandbox/forge-view.db`. Every session on this config shares that one app and store.
- The store tracks the repositories in `E2E_REPOS` **as the MCP server reads it**, not as your shell sets it: register the server with `E2E_REPOS=owner/name` (an `env` block in `.mcp.json`) or the app opens on an empty store. Without `path` the session opens on `/`.
- To poke around the sandbox's own data instead, use plain HTTP against the sandbox URL: `curl -s "$URL/api/search?q=release"` and `curl -s "$URL/repo/owner/name"`.

Live poking is not proof by itself. Re-run the journey as a `fvv web` spec for the record.

### TUI (tmux)

The TUI runs on the **sandbox store** through `bun run sandbox tui`, in this checkout's private tmux server and at 120x30 unless you ask for another size. The socket is derived from the checkout path and `fvv tui start` prints it, so two worktrees driven at once get two servers and never collide; it is never your own tmux server.

The session in that server is named by `$FVV_SESSION`, `fvv-tui` by default. **Two Reviewers in one worktree** each set `FVV_SESSION=<its tag>` before `fvv tui start`. `start`, `keys`, `wait`, `snap`, `stop` and `doctor` act on that session only, and `fvv tui stop` leaves the server up while another session is still driving it. The name holds **letters, digits, `_` and `-` only**: tmux reads `.` and `:` in a target as window and pane separators, so a session named with one could start and never be targeted again — `fvv` exits 2 on such a name instead. Every command targets that session exactly (`=name:`), so a name that is a prefix of another Stage's session never reaches it.

```sh
bun run fvv tui start prefapp/daggerverse  # tracks the repo into the sandbox store, starts the TUI at 120x30
bun run fvv tui start --size 170x40 prefapp/daggerverse  # the wide Item page: both panes show from 150 columns
bun run fvv tui start --fresh  # a new, empty store of this session's own: the empty Allowlist and a quiet Home
bun run fvv tui wait "Home" 60  # first screen drawn
bun run fvv tui keys j  # FIRST KEY: dismisses the "website also uses this store" warning if shown
bun run fvv tui wait "j/k move" 10  # Home footer: ready for input
bun run fvv tui keys /  # open Search
bun run fvv tui keys -l "release firestartr-bootstrap 1.5.0"  # -l = literal text
bun run fvv tui keys Enter
bun run fvv tui wait "prefapp/daggerverse#" 30
bun run fvv tui snap "$E/03-item.txt"  # plain-text screen
bun run fvv tui snap --ansi "$E/04-item-ansi.txt"  # same screen with its colour
bun run fvv tui stop
```

`--size COLSxROWS` (or `--size=COLSxROWS`) is validated; anything else exits 2. Start at 150 columns or wider to drive the Item page's two-pane layout: below that it is one tab at a time.

Keys are sent one write each, and after `Escape` (or `C-[`) `fvv` waits 0.1 s before the next one, so the next key arrives on its own. Glued to the Escape it would be read as an alt chord: `Escape R` arrives as alt-R and closes nothing. Flags go before the keys and are `-l` (literal text) and `-H` (hex) only; `--` ends them, so a key starting with `-` still arrives (`fvv tui keys -- -x`, and a lone `-` is a key), and `fvv tui keys -l Escape` sends those six characters with no wait, because it is not the Escape key. To watch the TUI yourself, attach to the socket `fvv tui start` printed: `tmux -L <socket> attach -t "=<session>:"`. Detach with `C-b d`.

`fvv tui snap <file>` writes plain text, which is what a diff wants. **Bands, focus marks, carets and faint tones need `--ansi`**: they exist only in the styled cells, so `fvv tui snap --ansi <file>` is the proof for a highlighted row, a focused pane or a dimmed label.

Footers that mark each screen ready, from `src/tui/*.ts`. Each footer drops middle keys to fit the width and keeps `? help` and the way out (`q quit` on Home, `q back` elsewhere) at any width:

- Home: at 120 columns with a scrollable Preview, `j/k move · enter open · J/K scroll preview · p unpin · r repository · o y link · R reload · / search · ? help · q quit` (without Preview, `J/K scroll preview` is omitted). Stable wait substrings: `j/k move`, `? help · q quit`.
- Repository view: at 120 columns, `j/k move · enter open · 1/2 PRs/Issues · c open/closed · x untrack · o y link · R reload · / search · ? help · q back` (`J/K scroll preview` is dropped at 120 columns and appears only on wider terminals). Stable wait substrings: `1/2 PRs/Issues`, `? help · q back`.
- Item page: header `Home › #N` (or `Home › owner/name › #N`), tabs `1 Overview`, `2 History`, `3 Diff` (PRs only). Footer ends with `? help · q back` and starts with `1/2/3 tabs · j k scroll` (PR Overview), `1/2 tabs · j k scroll` (issue Overview), `j k move · d u page` (History), or `j k scroll · space fold` (Diff). At 150 columns or wider the footer adds `< > = split` and the Overview shows both panes. Whole-footer overrides: Links list `Links: j k move · enter open · esc L close`, `U` confirm `Update branch? y/n`, missing item `R reload · ? help · q back`.
- `?` opens help on any screen, with footer `Help: ? or esc close`. `q` backs out or quits. `C-c` always quits.

## Evidence

Everything goes under `.verify/<UTC stamp>-<slug>/`, created by `fvv evidence <slug>`. The directory is gitignored and survives `fvv cleanup`. Scratch specs live in `.verify/specs/`.

| Lane | Artifacts in `$E` |
| --- | --- |
| `fvv web` | `<spec>.e2e.ts` (the exact journey), `e2e/report.json`, `e2e/results/<test>/attempt-1/screenshots/NNN-<name>.png` (one per `app.screenshot`, plus `failure.png`), `e2e/results/<test>/trace.md` (each step and the accessibility tree at failure), `app.log` |
| TUI | `NN-<step>.txt` from `fvv tui snap`, one per step |
| Live or HTTP | your saved `curl` output, plus the URL and the doctor output |

Proof standards:

- **Exercise the real user path.** Click `#search-open`, press keys, follow links. Do not call `/api/*` routes in place of the UI they back. Do not seed through internal setters. The only sanctioned seeding script is `scripts/try-thread.ts`, which writes a Thread state for Agent Panel views; see `test/e2e/thread-composer.e2e.ts`.
- **Capture the action and the resulting state.** Take a screenshot or snap before the action, during it (an open modal or dialog), and after it, not only the last screen.
- **Verify side effects alongside the screen.**
  - Track, untrack and pin change the store. Confirm with a second read-only view: `FORGE_VIEW_DB=.sandbox/forge-view.db bun src/main.ts list`, or reload the page or relaunch the TUI and look again. In `fvv web`, read `.e2e/store/forge-view.db` the same way before the next run wipes it.
  - Update branch and Request Copilot review **write to GitHub** (`gh`). Only drive them on a PR you own and may change. Record the GitHub-side result with `gh pr view N -R owner/name --json …`.
  - The Agent Panel's commands run the real `claude` CLI. A PR Body Update edits a PR. A Conflict Resolution pushes a branch.
- **Mocks** belong only to unit tests (`src/web/server.test.ts` fakes `gh` and the Clock). A verification run uses real `gh` data.
- A failing journey is reported as a failure with its trace. Do not weaken the spec to make it pass. If the repository lacks the precondition, say so and add it to that feature's Gotchas.

## Cleanup

```sh
bun run fvv cleanup
```

This stops the fvv TUI session `$FVV_SESSION` (`fvv-tui` unless you set it) — the private tmux server goes with its last session, so another Stage's session survives — and removes any spec left in `test/e2e/verify/`. It stops the sandbox **only if `fvv sandbox` started it in this run**; the marker is `.verify/.sandbox-started-by-fvv`. Otherwise it prints `sandbox left alone`. The e2e runner already stopped its own app. `.verify/` is never deleted: tell the user the evidence path.

- Never kill by process name (`pkill bun`): the owner's `:4747` server is a `bun` process too.
- After a failed iteration, run `fvv cleanup` before retrying. Then `fvv doctor` should show `sandbox not running` (when you started it) and `no fvv TUI session`.

## Helpers

`bin/fvv` is the only helper. `fvv` with no arguments prints its usage:

```
fvv doctor | sandbox [--fresh] [owner/name ...] | evidence <slug>
fvv web <spec.e2e.ts> <evidence-dir> [owner/name,...]
fvv tui start [--size COLSxROWS] [--fresh] [owner/name ...] | keys [-l|-H] [--] <key> ... | wait <text> [secs] | snap [--ansi] <file> | stop
fvv selftest
fvv cleanup
```

## Feature map

`features/README.md` indexes the user-facing features. Read the feature file before you drive it. A proof that covers one entry point is incomplete when the feature lists others. Keep the map current with `/maintain-verification-skill`.
