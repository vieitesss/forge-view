# Forge View · M1 prototype (THROWAWAY)

This is a throwaway prototype of the M1 (Viewer) screens. It exists so the owner can click
through the layout and pick a graph library before the real build. It is not production code:
no tests, no SQLite, no writes to GitHub, no polish. Delete it once the decisions are captured.

Vocabulary comes from `GLOSSARY.md`: Tracked Repository, Item, In-flight PR, Link, Closing
Link, Relation Graph. GitHub is read-only through the machine's `gh` login (ADR 0002).

## Run

```sh
cd prototype/m1 && bun install && cd ../..   # once
bun prototype/m1/server.ts                   # http://127.0.0.1:4747
```

`PORT` overrides the port. It binds to `127.0.0.1` only. Tracked Repositories are hardcoded in
`src/config.ts`; the owner is whatever `gh api user` returns.

## What to click

| URL | Screen |
| --- | --- |
| `/` | Home: your In-flight PRs across all Tracked Repositories, each with its Links, and the Relation Graph |
| `/?graph=d3` , `/?graph=cytoscape` | Same page with the other graph library (the toggle also writes the URL) |
| `/repo/firestartr-pro/firestartr` | Repo page: open PRs, open issues, merged/closed in the last 30 days |
| `/item/firestartr-pro/firestartr/314` | Item page for a PR: body, Links, comments, review threads, CI checks, changed files with diff, one-hop graph |
| `/item/firestartr-pro/firestartr/111` | Item page for an Issue: body, Links, comments, one-hop graph |

Hover any Item reference or any graph node for a card with title, state, repo and the first
lines of the body. Every Item, repo and user also links to its GitHub URL.

## How it fetches

- Home renders immediately, then streams one Server-Sent Event per Tracked Repository
  (`/api/stream/home`). Each repository is one GraphQL request; a second batched GraphQL
  request resolves Link targets that point outside it.
- Repo pages reuse the same in-memory snapshot (60 s TTL).
- Item pages fetch the rest on open: comments and review threads (GraphQL), CI checks
  (GraphQL `statusCheckRollup`), changed files and their patches (REST `pulls/:n/files`),
  plus a search for PRs that reference the Item (`incoming` Links).
- Bodies are capped at 1200 chars in list/graph payloads; Item pages fetch the full body.

## Typecheck

```sh
bunx tsc --noEmit -p prototype/m1
```

## M2 spike (not part of the prototype UI)

`smoke/agent-sdk.ts` asks the Claude Agent SDK one question about one real Item through the
existing Claude Code login and prints streaming shape, wall time and cost:

```sh
bun prototype/m1/smoke/agent-sdk.ts [owner/repo] [number] [pr|issue]
```
