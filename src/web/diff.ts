// The Diff pane: a PR's changed files, each with its patch, in a stacked (unified) rendering.
// The split (side by side) table is built in the browser from the stacked lines, the first time
// split shows a file (client/diff.ts), so a PR read stacked never pays for it. CSS shows the one
// `data-diff-view` on <html> names.

import type { ChangedFile } from "../github/index.ts";
import { html, type SafeHtml } from "./html.ts";

/** Files over this many changed lines start collapsed. */
const COLLAPSE_OVER = 400;

export interface Row {
  kind: "hunk" | "add" | "del" | "ctx" | "note";
  old: number | null;
  new: number | null;
  /** The line without its +/-/space marker; a hunk header or note keeps its full text. */
  text: string;
}

export type SplitRow = { full: Row } | { left: Row | null; right: Row | null };

/** Rows of a unified-diff patch, numbered from each hunk header. */
export function parsePatch(patch: string): Row[] {
  const lines = patch.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const rows: Row[] = [];
  let old = 0;
  let next = 0;
  let inHunk = false;
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      inHunk = true;
      rows.push({ kind: "hunk", old: null, new: null, text: line });
    } else if (!inHunk) {
      continue;
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "note", old: null, new: null, text: line });
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", old: null, new: next++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", old: old++, new: null, text: line.slice(1) });
    } else {
      rows.push({ kind: "ctx", old: old++, new: next++, text: line.slice(1) });
    }
  }
  return rows;
}

/**
 * Side by side like GitHub: left is the old file, right the new. A run of removals pairs
 * row by row with the additions that follow it; what has no partner faces an empty cell.
 */
export function pairRows(rows: Row[]): SplitRow[] {
  const out: SplitRow[] = [];
  for (let i = 0; i < rows.length; ) {
    const row = rows[i]!;
    if (row.kind === "hunk" || row.kind === "note") {
      out.push({ full: row });
      i++;
    } else if (row.kind === "ctx") {
      out.push({ left: row, right: row });
      i++;
    } else {
      const dels: Row[] = [];
      const adds: Row[] = [];
      while (rows[i]?.kind === "del") dels.push(rows[i++]!);
      while (rows[i]?.kind === "add") adds.push(rows[i++]!);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}

/** The marker each stacked line's `.tx` starts with; the browser drops it to read the row's text. */
export const MARK = { add: "+", del: "-", ctx: " ", hunk: "", note: "" } as const;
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
