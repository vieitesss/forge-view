---
name: verify-forge-view
description: Launch, drive and prove Forge View, the local GitHub issues/PR viewer, through its one front end, the terminal UI (tmux), on private instances with real GitHub data. Use to confirm a change works in the real app, to capture terminal transcripts as proof, or before claiming a TUI feature is done.
---

# Verify Forge View

Forge View is a Bun app with one front end, the terminal UI:

- **TUI**: `bun src/main.ts` draws it in this terminal, on the store `FORGE_VIEW_DB` names.
- **Sandbox launch**: `bun run sandbox [owner/name ...]` draws the same UI on the store in `.sandbox/`.
- **CLI**: `bun src/main.ts track|untrack|list|pin|unpin|home` (secondary; prints and exits).

All data comes from GitHub through the signed-in `gh` CLI. There are no fixtures or seed scripts for Items: the seed is "track a real repository".

**Never touch the owner's live store**: `~/.forge-view/`. Do not drive it, and do not point `FORGE_VIEW_DB` at it. Every command below runs on a checkout's `.sandbox/` store or on the session store `fvv` makes, never on that one.

Run every command below from the checkout or worktree under review: the helper resolves the git work tree root from `$PWD` and drives that worktree's code, sandbox store, and `.verify/` directory. When `$PWD` is outside a git work tree, it falls back to the main checkout.

The helper is the `fvv` package script, the tracked file `.claude/skills/verify-forge-view/bin/fvv`, so every checkout and worktree carries it. Run it as `bun run fvv <args>`, from any directory in the checkout; this skill writes `fvv` for short, and its copyable blocks spell out `bun run fvv`. When only fvv's own output should print (`bun run` echoes its `$ …` line, and takes no `-s`), run `.claude/skills/verify-forge-view/bin/fvv <args>` from the checkout root.

## Launch

There is one private instance, driven in this checkout's own private tmux server. `fvv start` launches it:

```sh
bun run fvv start prefapp/daggerverse  # bun run sandbox prefapp/daggerverse, at 120x30
bun run fvv start --size 170x40 prefapp/daggerverse  # the Item page: both panes show at every width
bun run fvv start --fresh  # a new, empty store of this session's own: the empty Allowlist and a quiet Home
FVV_SESSION=fvv-tui-2 bun run fvv start --store-of fvv-tui  # a second TUI on the first session's store
```

- **Ready** when Home draws: `bun run fvv wait Home 90`, then `bun run fvv keys j` (the first key puts a front-end warning away if one is up, and moves as it always does) and `bun run fvv wait "? help" 30`. Run `fvv doctor` before the first drive: it must show no `FAIL`.
- **Usable** when the screen says what it is about to show. The first GitHub fetch takes several seconds: the corner shows `loading…`, a caught-up screen shows `fetched … ago`.
- A worktree starts without a store. `fvv start` (without `--fresh`) copies the main checkout's `.sandbox/forge-view.db` into it once, through SQLite's own `.backup`, and prints `copied .sandbox/forge-view.db from <main checkout>`. `--fresh` skips the copy: it runs on `.verify/stores/<session>.db`, recreated on each start. `~/.forge-view` is never read or copied.
- `--store-of SESSION` runs this session on another session's store, `.verify/stores/<SESSION>.db`, and draws it as it is: two TUIs on one store, which is what a proof that needs both screens wants. It recreates nothing and takes no `owner/name` (that store is the other session's); a store that session never made is an error naming the file and the command that makes it.
- `fvv start owner/name` adds a repository to the sandbox store first, through the command line's own `track`. That is the launch path, not proof of tracking.

There is one session per checkout, named by `$FVV_SESSION`, `fvv-tui` by default. **Two Reviewers in one worktree** each set `FVV_SESSION=<its tag>` before `fvv start`. `start`, `keys`, `wait`, `snap`, `stop` and `doctor` act on that session only, and `fvv stop` leaves the private tmux server up while another session is still driving it. Only `fvv selftest` drives a name of its own (`fvv-selftest`, see Selftest), so a Stage's TUI left up never fails it. The name holds **letters, digits, `_` and `-` only**: tmux reads `.` and `:` in a target as window and pane separators, so a session named with one could start and never be targeted again — `fvv` exits 2 on such a name instead. Every command targets that session exactly (`=name:`), so a name that is a prefix of another Stage's session never reaches it.

**Teardown:** `fvv cleanup`. See Cleanup.

## Doctor

```sh
bun run fvv doctor
```

This is read-only. It checks bun, tmux, `sqlite3` (a worktree's store copy needs it), `gh` sign-in (without it every fetch fails), the checkout revision and any uncommitted `src/` changes, `node_modules`, which repositories the sandbox store tracks, and whether the fvv TUI session is still up (a `WARN`: a leftover unless you started it). Any `FAIL` line means the instance is not worth driving: fix it or relaunch. Exit code 1 on any `FAIL`.

The app runs from source, so there is no build step. The "right version" is the checkout revision that doctor prints. A TUI started before your edit is still running the old code: relaunch with `fvv stop` then `fvv start`.

## Selftest

```sh
bun run fvv selftest
```

Run it once per session, before the first verify Review, from the checkout or worktree under review. It proves this skill still drives the app, in three steps that each print `PASS` or `FAIL`:

1. `fvv doctor` with no `FAIL`.
2. One TUI snap: `fvv start`, wait for Home, then `fvv snap <evidence-dir>/tui-home.txt`.
3. Teardown: no fvv TUI session of its own left.

It drives a session of its own, `fvv-selftest`, and not `FVV_SESSION`: a TUI your Stage left up under `FVV_SESSION` is neither a reason for it to fail nor something it stops, and teardown takes down only what selftest started. A session already under `fvv-selftest` is an interrupted selftest's leftover, and the run stops it before starting. So `FVV_SESSION` reaches every subcommand except selftest.

It drives only repositories the sandbox store already tracks, so it never tracks or fetches a new one and never grows the Allowlist. Evidence (the TUI screen and its log) lands in `.verify/<stamp>-selftest/`. An interrupted run tears down what it started, so Ctrl-C leaves nothing behind. A run stuck past 180 s stops itself and tears down the same way, so run it bare: macOS has no `timeout`. A step that dies before printing its own verdict — a bare command failing under `set -e`, such as the store copy — still ends the run with `selftest: FAIL, <step>` naming it. It exits 1 on any `FAIL`: the skill has drifted from the app, so report the failing step and open a `/maintain-verification-skill` item rather than driving with a recipe that no longer works.

## Drive

The TUI runs on the **sandbox store** while another Stage may be driving its own screens, in this checkout's private tmux server and at 120x30 unless you ask for another size. The socket is derived from the checkout path and `fvv start` prints it, so two worktrees driven at once get two servers and never collide; it is never your own tmux server.

```sh
bun run fvv start prefapp/daggerverse  # tracks the repo into the sandbox store, starts the TUI at 120x30
bun run fvv start --size 170x40 prefapp/daggerverse  # the Item page: both panes show at every width
bun run fvv start --fresh  # a new, empty store of this session's own: the empty Allowlist and a quiet Home
bun run fvv wait "Home" 60  # first screen drawn
bun run fvv keys j  # FIRST KEY: dismisses the "also uses this store" warning if shown, and moves too
bun run fvv wait "j/k move" 10  # Home footer: ready for input
bun run fvv keys /  # open Search
bun run fvv keys -l "release firestartr-bootstrap 1.5.0"  # -l = literal text
bun run fvv keys Enter
bun run fvv wait "prefapp/daggerverse#" 30
bun run fvv snap "$E/03-item.txt"  # plain-text screen
bun run fvv snap --ansi "$E/04-item-ansi.txt"  # same screen with its colour
bun run fvv stop
```

`--size COLSxROWS` (or `--size=COLSxROWS`) is validated; anything else exits 2. The Item page and Local branch page draw their two columns at every width. A list's Preview stands beside the list at 100 columns or wider, and `tab` moves the keys between the two; below 100 columns it is not drawn and the list takes the screen.

Keys are sent one write each, and after `Escape` (or `C-[`) `fvv` waits 0.1 s before the next one, so the next key arrives on its own. Glued to the Escape it would be read as an alt chord: `Escape R` arrives as alt-R and closes nothing. Flags go before the keys and are `-l` (literal text) and `-H` (hex) only; `--` ends them, so a key starting with `-` still arrives (`fvv keys -- -x`, and a lone `-` is a key), and `fvv keys -l Escape` sends those six characters with no wait, because it is not the Escape key. To watch the TUI yourself, attach to the socket `fvv start` printed: `tmux -L <socket> attach -t "=<session>:"`. Detach with `C-b d`.

**Modified keys and the mouse** go in as the raw sequences the TUI reads, sent with `-l`. tmux
sends `S-Enter` as a plain `\r`, so `shift-enter` goes as its CSI-u form. A mouse drag is SGR
reports: press, motion, release; `X;Y` is 1-based column;row.

```sh
bun run fvv keys -l $'\x1b[13;2u'  # shift-enter
bun run fvv keys -l $'\x1b[<0;81;2M'  # left button down at column 81, row 2
bun run fvv keys -l $'\x1b[<32;96;2M'  # drag to column 96
bun run fvv keys -l $'\x1b[<0;96;2m'  # release (lowercase m)
```

**Suspend and resume.** `bun run fvv keys C-z` does not leave the TUI suspended. The pane runs the
TUI as its own command with no shell behind it, so the OS ignores `SIGTSTP`. `tui` 0.5.3 then
re-enters the alternate screen after 100 ms.

To prove a real suspend and resume, start an interactive shell in the checkout's private tmux
socket, run `bun src/main.ts` against a throwaway store, suspend with `C-z`, and resume with `fg`:

```sh
(
  set -euo pipefail
  export FVV_SESSION="fvv-suspend-$$"
  sock="fvv-$(printf %s "$(git rev-parse --show-toplevel)" | cksum | cut -d' ' -f1)"
  mkdir -p .verify/stores
  store="$(mktemp -d .verify/stores/suspend-XXXXXX)"
  trap 'bun run fvv stop >/dev/null 2>&1 || true; rm -rf "$store"' EXIT

  wait_shell() {
    for _ in $(seq 1 75); do
      tmux -L "$sock" capture-pane -p -t "=$FVV_SESSION:" | grep -qF -- "$1" && return 0
      sleep 0.2
    done
    echo "timed out waiting for: $1" >&2; return 1
  }

  tmux -L "$sock" -f /dev/null new-session -d -s "$FVV_SESSION" -x 120 -y 30 \
    "PS1='READY> ' bash --norc --noprofile -i"
  wait_shell "READY>"
  bun run fvv keys -l "FORGE_VIEW_DB=$store/forge-view.db bun src/main.ts"
  bun run fvv keys Enter
  bun run fvv wait "Home" 30
  echo "before C-z: alternate_on=$(tmux -L "$sock" display-message -t "=$FVV_SESSION:" -p '#{alternate_on}')"

  bun run fvv keys C-z
  wait_shell "Stopped"
  echo "after  C-z: alternate_on=$(tmux -L "$sock" display-message -t "=$FVV_SESSION:" -p '#{alternate_on}')"
  tmux -L "$sock" capture-pane -p -t "=$FVV_SESSION:" | grep -E 'Stopped|READY>'

  bun run fvv keys -l "fg"
  bun run fvv keys Enter
  bun run fvv wait "Home" 15
  echo "after  fg:  alternate_on=$(tmux -L "$sock" display-message -t "=$FVV_SESSION:" -p '#{alternate_on}')"
)
```

Expect `alternate_on=1` before `C-z`, `alternate_on=0` with `Stopped` and the `READY>` prompt after
`C-z`, and `alternate_on=1` after `fg`.

A TUI started from a shell with `bun run sandbox` still leaves the shell without a prompt after
`C-z`. `bun src/main.ts` stops and leaves the alternate screen, while `bun run` and
`scripts/sandbox.ts` stay in the foreground waiting on it.

`fvv snap <file>` writes plain text, which is what a diff wants. **Bands, focus marks, carets and faint tones need `--ansi`**: they exist only in the styled cells, so `fvv snap --ansi <file>` is the proof for a highlighted row, a focused pane or a dimmed label.

Footers that mark each screen ready, from `src/tui/*.ts` and a live drive at 120x30 and 170x40. Each footer drops middle keys to fit the width and keeps `? help` and the way out (`q quit` on Home, `q back` elsewhere) at any width:

- Home, with rows, at 120 and 170 columns with an Item focused: `j/k move · enter open · L Links · tab preview · J/K scroll · p unpin · r repo · o y link · R reload · / search · ? help · q quit`. The Preview stands beside the list from 100 columns up, so the keys that move into it and scroll it are in the footer at both widths; on a repository's header that Preview is the repository's summary, which takes no keys, and the footer drops `tab preview` and `J/K scroll`. With no rows the list keys drop: `/ search · R reload · ? help · q quit`. Stable wait substrings under `fvv`: `j/k move`, `? help`, `q quit`.
- Repository view opens on its Code tab at 120 and 170 columns: `j/k scroll · d/u page · gg/G ends · w wrap · 1/2/3 gp/gi · x untrack · o y link · R reload · / search · ? help · q back`; on PRs or Issues at 120 and 170 columns: `j/k move · enter open · L Links · t Labels · 1/2/3 gp/gi · c open/closed · x untrack · J/K scroll preview · o y link · R reload · / search · ? help · q back`. These are the normal-mode footers; under `fvv`'s Debug mode the footer appends ` · ctrl-o debug comment`, which drops `1/2/3 gp/gi` from Code and the lists at 120 columns (it stays at 170 columns). Stable wait substrings under `fvv` at 120 and 170 columns: `j/k scroll` on Code, `j/k move` on PRs or Issues, `? help`.
- Item page: header is the trail you came by, `Home › #N`, `Home › owner/name › #N`, or `Home › #508 › #517` when the Item was opened from another; pane titles `1 Overview`, `2 History`, `3 Diff`, `4 Files` (PRs only), with the right pane's title naming both tabs (`1 Overview · 3 Diff`). At every width the left column holds History over Files (History alone on an Issue) and the right pane is Overview or Diff. Footer starts `1/2/3/4 panes · tab focus · H history · F files · j k scroll` (PR Overview) or `1/2 panes · tab focus · H history · j k scroll` (issue Overview) and adds `< > = width` while the left column shows, then `w wrap · L Links (N) · o y link` at 170 columns; at 120 columns it is `1/2/3/4 panes · tab focus · H history · F files · j k scroll · o y link · R reload · / search · ? help · q back` (the Issue's `1/2 panes`). Per-pane footers: History `j k move · d u page · gg G ends · space fold · h l fold/unfold · gd thread in the Diff · …`, Diff or Files `j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · …`. Whole-footer overrides: Links list `Links: j k move · enter l open · o y link · esc L close`, `U` confirm `Update branch? y/n`, missing item `R reload · ? help · q back`.
- `?` opens help on any screen, with footer `Help: ? or esc close`. `q` backs out or quits. `C-c` always quits.
- Two TUIs on one store: `FVV_SESSION=fvv-tui-2 bun run fvv start --store-of fvv-tui` starts the second one in its own session, on the first one's store. It starts with `The TUI (pid …) also uses this store: both poll GitHub · any key dismisses`, and the first key dismisses it and still does its job.

## Evidence

Everything goes under `.verify/<UTC stamp>-<slug>/`, created by `fvv evidence <slug>`. The directory is gitignored and survives `fvv cleanup`.

| Lane | Artifacts in `$E` |
| --- | --- |
| TUI | `NN-<step>.txt` from `fvv snap`, one per step (`--ansi` for anything the colour proves), plus the store reads below |

Proof standards:

- **Exercise the real user path.** Press keys and follow screens. Do not seed through internal setters; a store mutation is proved through the UI that makes it.
- **Capture the action and the resulting state.** Snap before the action, during it (an open Search box or a `y/n` question), and after it, not only the last screen.
- **Verify side effects alongside the screen.** Track, untrack and pin change the store. Confirm with a second read-only view: `FORGE_VIEW_DB=<store> bun src/main.ts list` for the Allowlist, `FORGE_VIEW_DB=<store> bun src/main.ts home` for what Home shows, Pinned Issues included. The store is the checkout's `.sandbox/forge-view.db` or the session's `.verify/stores/<session>.db`.
- Update branch **writes to GitHub** (`gh`). Only drive it on a PR you own and may change. Record the GitHub-side result with `gh pr view N -R owner/name --json …`.
- A verification run uses real `gh` data. There are no fixtures for Items.
- A failing journey is reported as a failure with its snaps. Do not weaken the drive to make it pass. If the repository lacks the precondition, say so and add it to that feature's Gotchas.

## Cleanup

```sh
bun run fvv cleanup
```

This stops the fvv TUI session `$FVV_SESSION` (`fvv-tui` unless you set it) — the private tmux server goes with its last session, so another Stage's session survives. `.verify/` is never deleted: tell the user the evidence path.

- Never kill by process name (`pkill bun`): the owner's own app is a `bun` process too.
- After a failed iteration, run `fvv cleanup` before retrying. Then `fvv doctor` should show `no fvv TUI session`.

## Helpers

`bin/fvv` is the only helper. `fvv` with no arguments prints its usage:

```
fvv doctor | evidence <slug>
fvv start [--size COLSxROWS] [--fresh | --store-of SESSION] [owner/name ...] | keys [-l|-H] [--] <key> ... | wait <text> [secs] | snap [--ansi] <file> | stop
fvv selftest
fvv cleanup
```

## Feature map

`features/README.md` indexes the user-facing features. Read the feature file before you drive it. A proof that covers one entry point is incomplete when the feature lists others. Keep the map current with `/maintain-verification-skill`.
