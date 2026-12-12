# The Diff highlighter caps line length instead of timing each line

Shiki's default 500 ms per-line time limit made what a frame drew depend on CPU speed, and the Markdown frame test flaked on it. So `src/highlight.ts` runs Shiki with `tokenizeTimeLimit: 0` and draws any line longer than `LINE_LIMIT` (1000 characters) plain, keeping the grammar state the lines above it left. A piece Shiki refuses is read once more from the grammar's start, and if that fails too it is drawn plain (`src/diff-ink.ts`).

## Considered options

- **Keep the time limit.** Rejected: the same diff highlights differently on a loaded machine, so frames and their tests are not deterministic.
- **No time limit and no cap.** Rejected: a Review measured a 23 s stall on one 200 kB minified JavaScript line.

## Consequences

- Lines over 1000 characters are never highlighted.
- The cap does not bound every slow case: deeply nested TypeScript generics spread over many short lines can still take minutes (#19).
