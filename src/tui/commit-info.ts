// The rows a commit's section shows above its Diff: its message, wrapped to the pane with blank lines
// kept, then who wrote it and when and the pull request it came from, then the totals its files add up
// to. A commit whose files are still loading or failed has no totals yet; the section shows the same
// first rows and the caller puts its word under them.

import { text, truncate, wrap, type Frame, type Rect } from "tui";

import type { HistoryCommit } from "../github/index.ts";
import { ago } from "../home.ts";
import type { PaneSink } from "./encode.ts";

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
  /** What the last layout was made for: the pane's columns and rows, `m`'s choice, and the totals or
   * none while loading. */
  key: string;
  rows: CommitLine[];
  /** Whether `m` showed the whole message rather than cutting it to a third of the pane's rows. */
  expanded: boolean;
  /** Whether the message was taller than a third of the pane's rows, so `m` has something to do. */
  tall: boolean;
  /** The pane's columns and rows the last layout was made for, which `m` lays out again. */
  columns: number;
  paneRows: number;
}

export function createCommitSection(info: HistoryCommit): CommitSection {
  return { info, key: "", rows: [], expanded: false, tall: false, columns: 0, paneRows: 0 };
}

/** Flips the message's cut when it is tall enough for `m` to act; false when it is short. */
export function toggleCommitSection(section: CommitSection): boolean {
  if (!section.tall) return false;
  section.expanded = !section.expanded;
  return true;
}

/** Lays the section's rows out for `columns` and `totals`, returning the previous row count when it
 * was laid out before, or null on the first layout. */
export function layoutCommitSection(
  section: CommitSection,
  columns: number,
  paneRows: number,
  totals: CommitTotals | null,
): number | null {
  const previous = section.key === "" ? null : section.rows.length;
  const totalsKey = totals === null ? "-" : `${totals.files},${totals.additions},${totals.deletions}`;
  const key = `${columns}|${paneRows}|${section.expanded ? "1" : "0"}|${totalsKey}`;
  if (key === section.key) return null;
  section.key = key;
  section.columns = columns;
  section.paneRows = paneRows;
  const message = wrap(section.info.message, Math.max(1, columns));
  const messageRows = message.length > 0 ? message : [""];
  const limit = Math.max(1, Math.floor(Math.max(0, paneRows) / 3));
  section.tall = messageRows.length > limit;
  const cut = section.tall && !section.expanded;
  const shown = cut ? messageRows.slice(0, limit - 1) : messageRows;
  const rows: CommitLine[] = shown.map((text) => ({ role: "message", text }));
  if (cut) {
    const hidden = messageRows.length - shown.length;
    rows.push({ role: "more", text: `… ${hidden} more ${hidden === 1 ? "line" : "lines"} · m` });
  }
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
function commitLineText(row: CommitLine, now: number): string {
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

/** Draws one section row at `y` in `pane`: its words cut to the pane, the muted style for every row
 * but the message, and its whole text in Debug mode when the pane cut it. */
export function drawCommitRow(
  frame: Frame,
  pane: Rect,
  y: number,
  row: CommitLine,
  now: number,
  style: (muted: boolean) => number,
  log?: PaneSink,
): void {
  const whole = commitLineText(row, now);
  const words = truncate(whole, pane.columns);
  text(frame, pane.x, y, words, style(row.role !== "message"), pane);
  log?.line(words, whole === words ? undefined : whole);
}
