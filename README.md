<p align="center">
  <img src="docs/icon.svg" alt="Forge View icon" width="80" height="80">
</p>

<h1 align="center">Forge View</h1>

<p align="center">
  A local, single-user terminal app that shows GitHub issues and pull requests across the repositories you choose to track.
</p>

<p align="center">
  <a href="https://github.com/vieitesss/forge-view/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/vieitesss/forge-view/check.yml?branch=main&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/Bun-000000?logo=bun&logoColor=white" alt="Bun">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/GitHub--only-181717?logo=github&logoColor=white" alt="GitHub-only">
</p>

## Requirements

Install these required tools before you set up Forge View:

- [Bun](https://bun.sh) installs dependencies and runs the app.
- [GitHub CLI](https://cli.github.com), signed in with `gh auth login`, supplies the token Forge View uses for GitHub requests.

Forge View reads a token from `GH_TOKEN`, `GITHUB_TOKEN`, or `gh auth token`, in that order, and sends requests directly to `api.github.com`. Forge View keeps the token only in memory and never stores it. When no token is available, Forge View falls back to `gh`. Direct requests target only `api.github.com`, so GitHub Enterprise and `GH_HOST` setups use the `gh` fallback.

Install [just](https://github.com/casey/just) to run the `justfile` recipes below. It is optional.

## Setup

Run these commands to clone Forge View, track your first repository, and open the app:

```sh
git clone https://github.com/vieitesss/forge-view.git
cd forge-view
just install
just track owner/name
fv
```

`just install` also links `fv` onto your PATH (`~/.bun/bin`, or `BIN_DIR=/dir`), so `fv` and `fv list` run this checkout's latest code after a merge, with no reinstall.

Without `just`, run the equivalent `bun` commands:

```sh
git clone https://github.com/vieitesss/forge-view.git
cd forge-view
bun install
bun src/main.ts track owner/name
bun src/main.ts
```

`fv` with no command opens Forge View in your terminal. It shows only repositories in your allowlist. Press `?` for the keys and `q` to quit.

## Usage

Manage your allowlist, your pinned issues and a pull request's review notes from the command line. Each command updates the SQLite store and exits.

| Action | With `just` | With `bun` |
| --- | --- | --- |
| Track a repository | `just track owner/name` | `bun src/main.ts track owner/name` |
| Untrack a repository | `just untrack owner/name` | `bun src/main.ts untrack owner/name` |
| List tracked repositories | `just list` | `bun src/main.ts list` |
| Pin an issue | `just pin owner/name#123` | `bun src/main.ts pin owner/name#123` |
| Unpin an issue | `just unpin owner/name#123` | `bun src/main.ts unpin owner/name#123` |
| Print home from the cache | `just home` | `bun src/main.ts home` |
| List a pull request's open notes | `just notes owner/name#123` | `bun src/main.ts notes owner/name#123` |
| Reply to a note | `just note reply n12 "text"` | `bun src/main.ts note reply n12 "text"` |
| Resolve a note | `just note resolve n12` | `bun src/main.ts note resolve n12` |
| Print the skill for an agent | `just skill` | `bun src/main.ts skill` |

`pin` and `unpin` take an Issue as `owner/name#123` or as its GitHub URL, and print the Issue they pinned or unpinned. `home` prints each tracked repository with its listing's age, then its in-flight PRs and pinned issues; `home owner/name` prints only the named repositories, and `--json` prints the sections as JSON: `just home --json`, `bun src/main.ts home owner/name --json`.

`notes` takes one pull request, fetches it, and prints its open notes beside its unresolved inline GitHub comments: each one's id, file, side, line range, the code it covers, its body and its replies. A block is marked `outdated` when its lines no longer stand where they were written — a note then shows the code it was written on, and a GitHub comment shows none, since GitHub holds that code and `notes` reads no comment's code but the diff's. `--all` adds the resolved ones and `--json` prints the same fields as JSON. GitHub comments are read-only and carry their GitHub link; only notes can be answered. `note reply n12 "text"` answers a note as `agent` and `note resolve n12` closes it.

`skill` prints the skill bundled with Forge View: the `fv` commands an agent runs, what each prints, and the loop for a pull request's notes — read them, change the code, reply, resolve. It needs no store, so an agent can learn the command line before one exists.

Run `fv help` for the usage.

Set `FORGE_VIEW_DB` to change the path of the SQLite database file. It defaults to `~/.forge-view/forge-view.db`.

## Development

Read [AGENTS.md](AGENTS.md) for development rules and workflow, and run `bun run check` or `just check` before you commit.
