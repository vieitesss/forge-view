// A changed file's patch, read the same way by both front ends: the website's Diff pane and the
// TUI's. A patch is a list of numbered rows, and those rows pair into the side-by-side view.

/** Files over this many changed lines start folded, in both front ends. */
export const COLLAPSE_OVER = 400;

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

/** The marker each stacked line starts with; the split cells and the TUI's Diff drop it to read the text. */
export const MARK = { add: "+", del: "-", ctx: " ", hunk: "", note: "" } as const;
