# Debug comments are JSON files beside the store, resolved by deleting them

On 2026-12-14 the owner decided (issue #60) that a Debug comment is one JSON file in a `debug` folder beside the store file, written only when `FORGE_VIEW_DEBUG=1`. An agent lists the folder, reads each file, and resolves a Debug comment by deleting its file. A Debug comment is about Forge View's own code, not a pull request, so the file is its whole interface: the store, the `fv` command line and the shipped `fv` skill know nothing of it, and only the repo-local `debug-comments` skill describes the file shape.

## Considered Options

- Store Debug comments as Notes, answered through `fv` like ADR 0009: rejected, because a Note belongs to a pull request's Diff and is durable owner state, while a Debug comment points at the TUI, needs no reply, and should be gone once fixed.

## Consequences

- Each Screen and floating window encodes its own part next to its draw code; the file shape is versioned (`v`), and a change to it updates the `debug-comments` skill in the same change.
- The folder holds the owner's private remarks and screen contents; it is never committed.
