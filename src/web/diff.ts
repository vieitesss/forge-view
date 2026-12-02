// The Diff pane: a PR's changed files, each with its patch, in a stacked (unified) and a
// split (side by side) rendering. Both are in the page; CSS shows the one `data-diff-view`
// on <html> names (see client/diff.ts), so the choice needs no re-render.

import type { ChangedFile } from "../github/index.ts";
import { esc } from "./layout.ts";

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

const MARK = { add: "+", del: "-", ctx: " ", hunk: "", note: "" } as const;
const num = (n: number | null): string => `<span class="ln">${n ?? ""}</span>`;

function stackedHtml(rows: Row[]): string {
  const lines = rows.map(
    (r) => `<div class="dl ${r.kind}">${num(r.old)}${num(r.new)}<span class="tx">${MARK[r.kind]}${esc(r.text)}</span></div>`,
  );
  return `<div class="diff diff-stacked">${lines.join("")}</div>`;
}

function splitHtml(rows: SplitRow[]): string {
  const cell = (row: Row | null, side: "old" | "new"): string =>
    row ? `<td class="ln">${row[side] ?? ""}</td><td class="tx ${row.kind}">${esc(row.text)}</td>` : `<td class="ln"></td><td class="tx gap"></td>`;
  const trs = rows.map((r) =>
    "full" in r
      ? `<tr class="${r.full.kind}"><td class="ln"></td><td class="tx ${r.full.kind}" colspan="3">${esc(r.full.text)}</td></tr>`
      : `<tr>${cell(r.left, "old")}${cell(r.right, "new")}</tr>`,
  );
  return `<table class="diff diff-split">${trs.join("")}</table>`;
}

function fileBlock(file: ChangedFile): string {
  const open = file.additions + file.deletions <= COLLAPSE_OVER ? " open" : "";
  const rows = file.patch ? parsePatch(file.patch) : [];
  const body = rows.length
    ? stackedHtml(rows) + splitHtml(pairRows(rows))
    : `<p class="muted">No diff shown</p>`;
  return `<details class="file"${open}><summary><span class="name">${esc(file.path)}</span> ` +
    `<span class="add-count">+${file.additions}</span> <span class="del-count">−${file.deletions}</span></summary>${body}</details>`;
}

/** The Diff pane's content for a PR: heading with totals, the view switch, one block per file. */
export function diffPane(files: ChangedFile[]): string {
  const added = files.reduce((sum, f) => sum + f.additions, 0);
  const removed = files.reduce((sum, f) => sum + f.deletions, 0);
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  return `<section class="panel" id="panel-diff"><div class="panel-head"><h2>Changed files · ${count} ` +
    `<span class="add-count">+${added}</span> <span class="del-count">−${removed}</span></h2>` +
    `<div class="seg" role="group" aria-label="Diff view"><button type="button" data-diff-view="stacked">Stacked</button>` +
    `<button type="button" data-diff-view="split">Split</button></div></div>` +
    (files.map(fileBlock).join("") || `<p class="muted">No changed files</p>`) + `</section>`;
}
