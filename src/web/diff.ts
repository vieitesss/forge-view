// The Diff pane: a PR's changed files, each with its patch, in a stacked (unified) rendering.
// The split (side by side) table is built in the browser from the stacked lines, the first time
// split shows a file (client/diff.ts), so a PR read stacked never pays for it. CSS shows the one
// `data-diff-view` on <html> names.

import { COLLAPSE_OVER, MARK, parsePatch, type Row, type SplitRow } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { html, type SafeHtml } from "./html.ts";

const num = (n: number | null): SafeHtml => html`<span class="ln">${n}</span>`;

/** A patch's stacked lines: the renderer the Diff pane and the Agent Panel's Activity share. */
export function stackedHtml(rows: Row[]): SafeHtml {
  const lines = rows.map(
    (r) => html`<div class="dl ${r.kind}">${num(r.old)}${num(r.new)}<span class="tx">${MARK[r.kind]}${r.text}</span></div>`,
  );
  return html`<div class="diff diff-stacked">${lines}</div>`;
}

/**
 * The split table for one file, built in the browser from that file's stacked lines. It is the
 * only renderer of the side-by-side markup, so the CSS and both paths agree on it.
 */
export function splitHtml(rows: SplitRow[]): SafeHtml {
  const cell = (row: Row | null, side: "old" | "new"): SafeHtml =>
    row ? html`<td class="ln">${row[side]}</td><td class="tx ${row.kind}">${row.text}</td>` : html`<td class="ln"></td><td class="tx gap"></td>`;
  const trs = rows.map((r) =>
    "full" in r
      ? html`<tr class="${r.full.kind}"><td class="ln"></td><td class="tx ${r.full.kind}" colspan="3">${r.full.text}</td></tr>`
      : html`<tr>${cell(r.left, "old")}${cell(r.right, "new")}</tr>`,
  );
  return html`<table class="diff diff-split">${trs}</table>`;
}

function fileBlock(file: ChangedFile): SafeHtml {
  const open = file.additions + file.deletions <= COLLAPSE_OVER && html` open`;
  const rows = file.patch ? parsePatch(file.patch) : [];
  const body = rows.length ? stackedHtml(rows) : html`<p class="muted">No diff shown</p>`;
  return html`<details class="file"${open}><summary><span class="name">${file.path}</span> <span class="add-count">+${file.additions}</span> <span class="del-count">−${file.deletions}</span></summary>${body}</details>`;
}

/** The Diff pane's content for a PR: heading with totals, the view switch, one block per file. */
export function diffPane(files: ChangedFile[]): SafeHtml {
  const added = files.reduce((sum, f) => sum + f.additions, 0);
  const removed = files.reduce((sum, f) => sum + f.deletions, 0);
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  return html`<section class="panel" id="panel-diff"><div class="panel-head"><h2>Changed files · ${count} <span class="add-count">+${added}</span> <span class="del-count">−${removed}</span></h2><div class="seg" role="group" aria-label="Diff view"><button type="button" data-diff-view="stacked">Stacked</button><button type="button" data-diff-view="split">Split</button></div></div>${files.length ? files.map(fileBlock) : html`<p class="muted">No changed files</p>`}</section>`;
}
