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
| `/` | Home: your In-flight PRs, one section per Tracked Repository, each PR one line (#number + title). A repository appears only when it has at least one In-flight PR |
| `/repo/firestartr-pro/firestartr` | Repo page: Pull requests and Issues tabs (state, #n, title, author, updated; Score placeholder on issues) |
| `/repo/prefapp/daggerverse` | Same, another repository (more open Items) |
| `/item/firestartr-pro/firestartr/314` | Item page for a PR: Markdown body, Links, comments, review threads, CI checks, changed files with a stacked or split diff, one-hop graph |
| `/item/firestartr-pro/firestartr/111` | Item page for an Issue: Markdown body, Links, comments, one-hop graph |

Only the Item page has a Relation Graph, and it is scoped to that Item: its Links and one hop
out. It is d3-force in SVG; there is no second graph library.

The left sidebar is the navigation for every screen: Home, then the Tracked Repositories
grouped under their owner. It carries controls that persist in `localStorage`:

- Sidebar: the collapse button leaves a narrow rail with one initial per repository.
- Home list variant: A (dense GitHub-style rows), B (two lines), C (compact table).

Fonts are fixed, self-hosted in `fonts/`: Geist for the interface, Helix Mono for code and
diffs. Colours follow the system theme (`prefers-color-scheme`); there is no manual toggle.
- Diff view, on a PR Item page: stacked (default) or split side by side. Files over 300
  changed lines start collapsed; so do files GitHub sends without a patch.

Hover any Item reference or any graph node for a card with title, state, repo and the first
lines of the body. Every Item, repo and user also links to its GitHub URL.

## How it fetches

- Every Item and Repo page sends its shell immediately — sidebar, title, and one skeleton per
  section — then streams each section as its GitHub read finishes (an inline script per
  section, applied in arrival order). On `/item/prefapp/daggerverse/465` the shell leaves in
  about 3 ms and the page completes in about 2.5 s cold, 0.7 s warm.
- Home renders immediately, then streams one Server-Sent Event per Tracked Repository
  (`/api/stream/home`). Each repository is one GraphQL request; a second batched GraphQL
  request resolves Link targets that point outside it. Repositories with no In-flight PR
  send an event but render nothing.
- Repo pages reuse the same in-memory snapshot (60 s TTL): four lists in one GraphQL request.
- Item pages fetch the rest on open: comments and review threads (GraphQL), CI checks
  (GraphQL `statusCheckRollup`, grouped failing / pending / passing), changed files and their
  patches (REST `pulls/:n/files`), plus a search for PRs that reference the Item (`incoming`
  Links).
- Markdown bodies and comments are rendered server-side by GitHub itself
  (`POST /markdown`, GFM), cached per body, and `#123` / `owner/repo#123` references come back
  as links to the Item page. A failed render falls back to escaped text.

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
