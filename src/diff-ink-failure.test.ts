// A hunk the grammar stops reading partway: a piece Shiki refuses costs that piece and nothing more.
// A piece refused as the lines above left it is read once more from the start of the grammar, and a
// piece nothing can read is drawn plain, is not counted as read, and leaves the piece after it
// starting from the grammar's own state — never from a stale one that would make the rest of the hunk
// plain for good.
//
// The highlighter is faked because Shiki will not refuse text on demand; what the reader does with a
// refusal is the subject, not the refusal. The fake runs in a process of its own, as `mock.module`
// leaves an entry in the registry for the whole process (`src/agent/sdk-load.test.ts` says the same).

import { expect, test } from "bun:test";

/** One hunk of `lines` added lines of a TypeScript file: enough of them that the reader reads it in
 * pieces, each from the state the piece above it left. */
const PATCH = (lines: number): string =>
  JSON.stringify([`@@ -1,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, at) => `+const a${at + 1} = ${at + 1};`)].join("\n"));

/**
 * Reads the hunk as the TUI reads it — a frame that ran out of budget reads on in the next one, and
 * the language loads in between — with `highlightChunk` refusing every piece `refuse` answers true
 * for, given the piece's text and whether it was handed a state to read on from.
 */
const READER = (refuse: string, lines: number): string => `
import { mock } from "bun:test";

const highlight = await import("./src/highlight.ts");
// Read before the mock: it replaces the namespace's own binding in place, so asking it later would
// be asking the fake.
const realChunk = highlight.highlightChunk;
const refuse = ${refuse};
const refusals = [];
mock.module("./src/highlight.ts", () => ({
  ...highlight,
  highlightChunk: (path, text, state) =>
    refuse(text, state !== null)
      ? (refusals.push(state !== null), { tokens: [], state })
      : realChunk(path, text, state),
}));

const { inkFor, tokenisedLines } = await import("./src/diff-ink.ts");
const { parsePatch } = await import("./src/diff.ts");

const rows = parsePatch(${PATCH(lines)});
const before = tokenisedLines();
let ink = null;
for (let frame = 0; frame < 200 && (ink === null || ink.pending); frame++) {
  ink = inkFor("src/many.ts", rows);
  // The draw asks again when the language lands; there is no frame here to come back for it.
  if (ink === null) await new Promise((resolve) => { if (!highlight.whenHighlighted(() => resolve())) resolve(); });
}
const inked = (text) => [...(ink.new.get(rows.find((each) => each.text === text)) ?? [])].length > 0;
console.log(JSON.stringify({
  refusals,
  first: inked("const a1 = 1;"),
  after: inked("const a25 = 25;"),
  refused: inked("const a30 = 30;"),
  later: inked("const a50 = 50;"),
  last: inked("const a60 = 60;"),
  read: tokenisedLines() - before,
}));
`;

/** Runs a script in a bun process of its own, from the repository root, and answers with its JSON. */
const probe = (script: string): unknown => {
  const run = Bun.spawnSync({
    cmd: [process.execPath, "-e", script],
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.stderr.toString()).toBe("");
  return JSON.parse(run.stdout.toString());
};

const LINES = 60;
/** The reader's piece, as `advance` reads one: what one refusal costs the hunk's reading. */
const PIECE = 24;

test("a piece refused as the lines above left it costs only itself", () => {
  // Every piece but the first is handed a state to read on from, and refuses it as one that no longer
  // matches the text: the shape of a hunk that stops being coloured partway.
  expect(probe(READER("(_text, carried) => carried", LINES))).toEqual({
    refusals: [true, true],
    // The first piece had no state to be refused for; every piece after it was read again from the
    // start of the grammar, so the whole hunk is coloured and all of it counts as read.
    first: true,
    after: true,
    refused: true,
    later: true,
    last: true,
    read: LINES,
  });
});

test("a piece nothing can read is not counted as read, and the piece after it still is", () => {
  // Refused however it is read: once as the lines above left it, once more from the start.
  expect(probe(READER('(text) => text.includes("const a30")', LINES))).toEqual({
    refusals: [true, false],
    // Refused piece and first piece are read; the refused piece's own rows — `a25` is one of them —
    // are drawn plain, and the piece after it starts from the grammar's own state.
    first: true,
    after: false,
    refused: false,
    later: true,
    last: true,
    read: LINES - PIECE,
  });
});
