<p align="center">
  <img src="src/web/static/icon.svg" alt="Forge View icon" width="80" height="80">
</p>

<h1 align="center">Forge View</h1>

<p align="center">
  A local, single-user website that shows GitHub issues and pull requests across the repositories you choose to track.
</p>

<p align="center">
  <a href="https://github.com/vieitesss/forge-view/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/vieitesss/forge-view/check.yml?branch=main&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/Bun-000000?logo=bun&logoColor=white" alt="Bun">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/GitHub--only-181717?logo=github&logoColor=white" alt="GitHub-only">
</p>

## Requirements

Install these required tools before you set up Forge View:

- [Bun](https://bun.sh) installs dependencies and runs the server.
- [GitHub CLI](https://cli.github.com), signed in with `gh auth login`, fetches repositories, issues, and pull requests.

Install these optional tools to enable extra features:

- A signed-in `claude` CLI enables the **Agent** menu on item pages for PR body updates and conflict resolution.
- `rex`, `claude`, and a local checkout of the repository enable **Implement** on open issues. **Implement** opens a Rex terminal running Claude Code on the issue.
- [just](https://github.com/casey/just) runs the `justfile` recipes below.

## Setup

Run these commands to clone Forge View, track your first repository, and start the server:

```sh
git clone https://github.com/vieitesss/forge-view.git
cd forge-view
just install
just track owner/name
just start
```

`just install` also links `forge-view` onto your PATH (`~/.bun/bin`, or `BIN_DIR=/dir`), so `forge-view`, `forge-view tui` and `forge-view list` run this checkout's latest code after a merge, with no reinstall.

Without `just`, run the equivalent `bun` commands:

```sh
git clone https://github.com/vieitesss/forge-view.git
cd forge-view
bun install
bun src/main.ts track owner/name
bun run start
```

Open `http://127.0.0.1:4747` in your browser. Forge View shows only repositories in your allowlist.

## Usage

Manage your allowlist from the command line. Each command updates the SQLite store and exits.

| Action | With `just` | With `bun` |
| --- | --- | --- |
| Track a repository | `just track owner/name` | `bun src/main.ts track owner/name` |
| Untrack a repository | `just untrack owner/name` | `bun src/main.ts untrack owner/name` |
| List tracked repositories | `just list` | `bun src/main.ts list` |
| Start the server, restarting on changes under `src/` | `just start` | `bun run start` |
| Stop whatever listens on `PORT`, then start the server with the review overlay | `just preview` | `bun run start --review` |

`just start` and `just preview` restart the server when a file under `src/` changes and reload the
tabs already open; `bun src/main.ts` runs the server with no watcher.

Configure the server with these environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4747` | Sets the port that the local server binds on `127.0.0.1`. |
| `FORGE_VIEW_DB` | `~/.forge-view/forge-view.db` | Sets the path to the SQLite database file. |
| `REVIEW` | unset | Set to `1` to mount the review feedback overlay. You can also pass `--review` to `bun src/main.ts`. |
| `FEEDBACK_DIR` | unset | Sets the output directory for the review overlay send route. |
| `FEEDBACK_TO` | unset | Sets the recipient address for the review overlay send route. |

## Development

Read [AGENTS.md](AGENTS.md) for development rules and workflow, and run `bun run check` or `just check` before you commit.
