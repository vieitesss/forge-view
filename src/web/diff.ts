// The Diff pane: a PR's changed files, each with its patch, in a stacked (unified) rendering.
// The split (side by side) table is built in the browser from the stacked lines, the first time
// split shows a file (client/diff.ts), so a PR read stacked never pays for it. CSS shows the one
// `data-diff-view` on <html> names.
//
// A line's code colours reach this module as `CodeInk`: the website reads them off the highlighter
// (ink.ts) and the browser reads them back off the stacked lines it was given, so both renderings
// draw a line the same way.

import { COLLAPSE_OVER, MARK, parsePatch, type Row, type SplitRow } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { textHtml, type Painted } from "./code.ts";
import { html, type SafeHtml } from "./html.ts";
import type { CodeInk } from "./ink.ts";

/** What colours one file's rows, by its path: the server's highlighter (ink.ts), or nothing at all. */
export type InkOf = (path: string, rows: readonly Row[]) => CodeInk | null;

/** A turn of the event loop: what a request behind a Diff waits while the Diff is drawn. `setImmediate`
 * rather than a timer, because a timer is held to at least a millisecond, and a Diff takes hundreds of
 * turns: the page behind it would wait that millisecond each time. */
export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The colours a row's text is drawn with, on the side of the patch it is on: a removal takes the
 * old file's, an addition the new file's, and a context row is on both. */
const tokensAt = (ink: CodeInk | null, row: Row, side: "old" | "new"): readonly Painted[] | undefined =>
  ink === null ? undefined : (side === "old" ? ink.old : ink.new).get(row);

const num = (n: number | null): SafeHtml => html`<span class="ln">${n}</span>`;

/** How many patches' rows are kept: a page shows a PR's files, and every poll of it draws them again. */
const KEEP_PATCHES = 64;

/**
 * The rows a patch parses to, kept by the patch they came from. A poll re-renders the page it already
 * sent to see whether anything changed, and two things hang off the rows' identity: the ink, which
 * `ink.ts` caches on the rows array, and the parse itself. Without this a poll would tokenise every
 * Diff on the page again, for markup it throws away.
 */
const parsed = new Map<string, Row[]>();

export function rowsOf(patch: string): Row[] {
  const known = parsed.get(patch);
  if (known !== undefined) return known;
  const rows = parsePatch(patch);
  parsed.set(patch, rows);
  const oldest = parsed.keys().next();
  if (parsed.size > KEEP_PATCHES && !oldest.done) parsed.delete(oldest.value);
  return rows;
}

/** A patch's stacked lines: the renderer the Diff pane and the Agent Panel's Activity share. */
export function stackedHtml(rows: Row[], ink: CodeInk | null = null): SafeHtml {
  const lines = rows.map((r) => {
    const text = textHtml(r.text, tokensAt(ink, r, r.kind === "del" ? "old" : "new"));
    return html`<div class="dl ${r.kind}">${num(r.old)}${num(r.new)}<span class="tx">${MARK[r.kind]}${text}</span></div>`;
  });
  return html`<div class="diff diff-stacked">${lines}</div>`;
}

/**
 * The split table for one file, built in the browser from that file's stacked lines. It is the
 * only renderer of the side-by-side markup, so the CSS and both paths agree on it. Each cell
 * carries the row's kind as well as its class, because the number cell takes its own tint.
 */
export function splitHtml(rows: SplitRow[], ink: CodeInk | null = null): SafeHtml {
  const cell = (row: Row | null, side: "old" | "new"): SafeHtml =>
    row
      ? html`<td class="ln ${row.kind}">${row[side]}</td><td class="tx ${row.kind}">${textHtml(row.text, tokensAt(ink, row, side))}</td>`
      : html`<td class="ln"></td><td class="tx gap"></td>`;
  const trs = rows.map((r) =>
    "full" in r
      ? html`<tr class="${r.full.kind}"><td class="ln"></td><td class="tx ${r.full.kind}" colspan="3">${r.full.text}</td></tr>`
      : html`<tr>${cell(r.left, "old")}${cell(r.right, "new")}</tr>`,
  );
  return html`<table class="diff diff-split">${trs}</table>`;
}

function fileBlock(file: ChangedFile, inkOf: InkOf): SafeHtml {
  const open = startsOpen(file);
  const rows = file.patch ? rowsOf(file.patch) : [];
  // Only a file that starts open has its code coloured: a folded one is drawn plain, and stays
  // plain when the owner opens it.
  const body = rows.length ? stackedHtml(rows, open ? inkOf(file.path, rows) : null) : html`<p class="muted">No diff shown</p>`;
  return html`<details class="file"${open && html` open`}><summary><span class="name">${file.path}</span> <span class="add-count">+${file.additions}</span> <span class="del-count">−${file.deletions}</span></summary>${body}</details>`;
}

/** Whether a file's block starts open — and so whether its code is on screen and coloured: a file of
 * more than `COLLAPSE_OVER` changed lines starts folded, in both front ends. */
export const startsOpen = (file: ChangedFile): boolean => file.additions + file.deletions <= COLLAPSE_OVER;

/**
 * The Diff pane's content for a PR: heading with totals, the view switch, one block per file. It is
 * drawn a file a turn, so a page a request behind it asks for is answered while a big Diff is still
 * being drawn, instead of waiting for its last file.
 */
export async function diffPane(files: ChangedFile[], inkOf: InkOf = () => null): Promise<SafeHtml> {
  const added = files.reduce((sum, f) => sum + f.additions, 0);
  const removed = files.reduce((sum, f) => sum + f.deletions, 0);
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  const blocks: SafeHtml[] = [];
  for (const file of files) {
    blocks.push(fileBlock(file, inkOf));
    await turn();
  }
  return html`<section class="panel" id="panel-diff"><div class="panel-head"><h2>Changed files · ${count} <span class="add-count">+${added}</span> <span class="del-count">−${removed}</span></h2><div class="seg" role="group" aria-label="Diff view"><button type="button" data-diff-view="stacked">Stacked</button><button type="button" data-diff-view="split">Split</button></div></div>${files.length ? blocks : html`<p class="muted">No changed files</p>`}</section>`;
}
