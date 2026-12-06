# Forge View adds a TUI front end on Bun over the same core

On 2026-12-06 the owner decided to add a second front end to Forge View, a TUI started with `bun src/main.ts tui`. It lives in this repository beside `src/web` and uses the same core modules: `src/github`, `src/store`, `src/poller`, `src/agent`, and `src/implement`. The website stays.

The TUI uses the experimental `tui` npm package from `vercel-labs`, starting at version `0.2.1`. Because `vercel-labs` promises API changes before `1.0`, the repository pins `tui` to an exact version and bumps it on purpose as `tui` releases land. The TUI runs on Bun, the same runtime as the server. It does not use `tui`'s `scriptc` native binary, because `bun:sqlite`, `Bun.spawn`, and the Claude Agent SDK do not compile with it.

Only one front end runs against a given store at a time. Each front end runs its own poller and live Agent Sessions. Starting a second front end on a store that another instance already uses warns the owner and does not refuse.

The TUI omits web-only parts: the review feedback overlay, fonts, and CSS. Hover cards become a preview of the focused Item. The Relation Graph draws on `tui`'s braille canvas with the same `d3-force` layout. This ADR does not settle the layout. The owner will choose it from a prototype.

## Considered Options

- Compile the TUI with `tui`'s `scriptc` native binary. The owner rejected this because `bun:sqlite`, `Bun.spawn`, and the Claude Agent SDK do not compile with it.
- Refuse to start a second front end on the same store. The owner rejected this because a warning informs the owner without blocking startup with a lock.
- Replace the website with the TUI. The owner rejected this because the website stays as the other front end over the same core.

## Consequences

- Pinning `tui` to an exact version avoids surprise breaks from pre-`1.0` releases and requires deliberate upgrades when `tui` ships changes.
- Running two front ends against one store duplicates GitHub polling and splits live Agent Session state, so the startup check warns the owner instead of locking the store.
- Keeping `d3-force` for the Relation Graph lets the website and the TUI share layout logic, with the TUI drawing nodes and edges on `tui`'s braille canvas.
- Screen layout stays open until the prototype settles it.
