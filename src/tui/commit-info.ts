// The rows a commit's section shows above its Diff: its message, wrapped to the pane with blank lines
// kept, then who wrote it and when and the pull request it came from, then the totals its files add up
// to. A commit whose files are still loading or failed has no totals yet; the section shows the same
// first rows and the caller puts its word under them.

import { wrap } from "tui";

import type { HistoryCommit } from "../github/index.ts";
import { ago } from "../home.ts";

/** The files a commit changed, in the totals line's own terms. */
export interface CommitTotals {
  files: number;
  additions: number;
  deletions: number;
}

/** One row of a commit's section, before its text is made at the Clock's now. */
export type CommitLine =
  | { role: "message" | "more" | "blank"; text: string }
  | { role: "meta"; author: string | null; committedDate: string; pullRequest: HistoryCommit["pullRequest"] }
  | { role: "totals"; files: number; additions: number; deletions: number };

/** The section's laid-out state, kept on the open commit so a redraw with the same width and totals
 * builds no rows again, and so `m` keeps its choice while that commit stays open. */
export interface CommitSection {
  info: HistoryCommit;
  /** What the last layout was made for: the pane's columns and the totals, or none while loading. */
  key: string;
  rows: CommitLine[];
}

export function createCommitSection(info: HistoryCommit): CommitSection {
  return { info, key: "", rows: [] };
}

/** Lays the section's rows out for `columns` and `totals`, returning the previous row count when it
 * was laid out before, or null on the first layout. */
export function layoutCommitSection(
  section: CommitSection,
  columns: number,
  totals: CommitTotals | null,
): number | null {
  const previous = section.key === "" ? null : section.rows.length;
  const key = `${columns}|${totals === null ? "-" : `${totals.files},${totals.additions},${totals.deletions}`}`;
  if (key === section.key) return null;
  section.key = key;
  const message = wrap(section.info.message, Math.max(1, columns));
  const messageRows = message.length > 0 ? message : [""];
  const rows: CommitLine[] = messageRows.map((text) => ({ role: "message", text }));
  const { author, committedDate, pullRequest } = section.info;
  rows.push({ role: "meta", author, committedDate, pullRequest });
  if (totals !== null) {
    rows.push({ role: "totals", files: totals.files, additions: totals.additions, deletions: totals.deletions });
    rows.push({ role: "blank", text: "" });
  }
  section.rows = rows;
  return previous;
}

/** The words a section row shows at the Clock's `now`. */
export function commitLineText(row: CommitLine, now: number): string {
  if (row.role !== "meta" && row.role !== "totals") return row.text;
  if (row.role === "totals") {
    return `${row.files} ${row.files === 1 ? "file" : "files"} · +${row.additions} −${row.deletions}`;
  }
  const parts: string[] = [];
  const author = row.author?.trim() ?? "";
  if (author !== "") parts.push(author);
  parts.push(ago(row.committedDate, now));
  if (row.pullRequest !== null) {
    const { number, title } = row.pullRequest;
    const words = title.trim();
    parts.push(words === "" ? `#${number}` : `#${number} ${words}`);
  }
  return parts.join(" · ");
}
