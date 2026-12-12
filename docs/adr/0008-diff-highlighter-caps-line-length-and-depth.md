# The Diff highlighter caps line length and grammar depth instead of timing each line

Shiki's default 500 ms per-line time limit made what a frame drew depend on CPU speed, and the Markdown frame test flaked on it. So `src/highlight.ts` runs Shiki with `tokenizeTimeLimit: 0` and draws any line longer than `LINE_LIMIT` (1000 characters) plain, keeping the grammar state the lines above it left. A piece Shiki refuses is read once more from the grammar's start, and if that fails too it is drawn plain (`src/diff-ink.ts`).

A line's length is not all a line costs. The grammar state a line is read from is walked as it is read, so a line costs more the deeper the block sits; a block that opens a level with every line — generics nested across thousands of short lines, none of them near `LINE_LIMIT` — costs the square of its size. So a block is read a piece at a time (`DEPTH_PIECE`, 64 lines) and stops where the grammar sits deeper than `DEPTH_LIMIT` (512 levels): the lines below that are given no tokens and drawn in the code's own colour, and the state the block left is carried on, so the next piece a caller asks for stops in the same place.

## What the cost is

The cost is not one pattern backtracking. Timed line by line on one machine, a short TypeScript line read from the start of the grammar costs ~12 µs at any depth up to ~800 levels, then 23 µs at 1 200, 46 µs at 2 400 and 117 µs at 4 800: it tracks the depth of the state, which in a generics chain is the length of the block. The TypeScript grammar's `type-arguments`/`type-parameters` rules open a level on `<` and close it on `>`, so one level per line is what the shape does to the state; nothing in this repository can make the library walk less of it.

Measured before and after, same machine: 16 003 lines of `Array<` and `>` read whole took 4.0 s, and 44 ms read to the depth cap; a chain 1 000 lines long and one 8 000 lines long are now read to the same depth, so the reading no longer grows with the block.

## Considered options

- **Keep the time limit.** Rejected: the same diff highlights differently on a loaded machine, so frames and their tests are not deterministic.
- **No time limit and no cap.** Rejected: a Review measured a 23 s stall on one 200 kB minified JavaScript line.
- **A cap on the work a block may cost, in lines.** Rejected: a long block of ordinary code is linear and cheap, so a cap on its lines would take colours from code nobody complained about; what has to be bounded is the depth, which is what makes the work quadratic.
- **A different regex engine, or a different highlighter.** Not done here: it is a dependency change, and the depth cap bounds the shape without one.

## Consequences

- Lines over 1000 characters are never highlighted.
- A block nested more than 512 levels deep is not highlighted past that depth: the lines below it are drawn in the code's own colour, as a line past `LINE_LIMIT` is.
- Real code nests a few dozen levels at most, so the depth cap leaves what anyone writes coloured; a block's own length still costs its length, which a frame bounds by reading it a piece at a time (#19 was the square of it, and is bounded here).
