// The Diff tab's view: the changed files as a tree on the left, their patches on the right, one
// file's rows stacked or the old and new side by side. src/diff.ts reads the patches and pairs the
// rows; this module owns what the keys do to what is drawn. The view the owner last chose and
// whether lines wrap are remembered: `createDiffView` takes the settings they are kept in, every
// draw and key reads them there, and `diffKey` writes a new one. A code line starts cut at the
// pane's edge and `h`/`l` scroll it sideways, the gutter and its numbers staying where they are;
// `w` wraps it instead, and the row it goes on in keeps the code column. `o`/`y` name the cursor's
// line on GitHub, which the mount opens or copies. A code line's characters take the colours its
// language gives them once `src/highlight.ts` has them; until then — and where the tokens do not
// reach — the line keeps the ink its side of the patch gives it.

import { paint, split, text, truncate, widthOf, type Color, type Frame, type Key, type Rect, type StyleInput, type Theme } from "tui";

import type { Clock } from "../clock.ts";
import { inkFor, type Ink } from "../diff-ink.ts";
import { MARK, pairRows, parsePatch, startsOpen, type Row } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { whenHighlighted, type Token } from "../highlight.ts";
import { BASE_ANCHOR, WORKING_TREE_ANCHOR, linesOn, noteId, openNote, ownerWrote, type DiffComment, type NoteAnswer, type NoteDraft, type NoteSide, type NoteWrite } from "../notes.ts";
import type { Store } from "../store/index.ts";
import { cutCells, cellsWidth, wrapCells, type Stretch } from "./cells.ts";
import { drawPane, drawPaneMarks, errorNotice, paneTitleWords, type Notice, type PaneTitle } from "./chrome.ts";
import { drawCommitRow, layoutCommitSection, toggleCommitSection, type CommitLine, type CommitSection, type CommitTotals } from "./commit-info.ts";
import { NEEDS_BODY, composeKey, composerBox, linesNamed, startComposer, type ComposeAnswer, type ComposeSave, type ComposeTitle, type Composer } from "./composer.ts";
import { NOTE_MARK, boxHeight, boxesOf, covers, drawBox, type Box } from "./diff-notes.ts";
import { buildTree, clamp, clickTreeRow, drawTreeRows, flip, markOf, treeKey as keyTree, treeRows as rowsOf, type TreeMarks, type TreeNode, type TreeRow } from "./file-tree.ts";
import type { DiffScope } from "./diff-scope.ts";
import { drawInked } from "./draw-ink.ts";
import type { PaneRow, PaneSink } from "./encode.ts";
import { refold, type JumpFiles } from "./file-jump.ts";
import { followedTop, release, type Followed } from "./follow.ts";
import type { ClickedRow, RowDrag } from "./wide-page.ts";
import { CONTINUED, FOLD } from "./icons.ts";
import { movedTo, pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import type { HelpEntry, HelpSection, Intent, PaneIntent } from "./screen.ts";

/** What a file says when GitHub sent no patch: a binary file, or a diff it will not render. */
const NO_PATCH = "No diff shown";

/** The columns a line number takes. Both layouts leave one space after the numbers, then draw the
 * row's marker and its text. */
const NUMBER_COLUMNS = 4;

/** Split's divider between the old line on the left and the new one on the right. */
const DIVIDER = "│";

/** The width the diff area needs before Split is worth showing on its own; below it, Stacked. */
export const SPLIT_MIN_COLUMNS = 120;

/** How far one `h` or `l` moves the code sideways: eight columns, as the sketch steps them. */
const SCROLL_STEP = 8;

/** What a line says when it goes on past the pane's edge, on the left and on the right. */
const MORE_LEFT = "«";
const MORE_RIGHT = "»";

/** What a file's Outdated section opens with: the blocks whose code no longer stands under them. */
const OUTDATED = "Outdated";

/** What the Diff's tail section opens with: outdated Comments on files this PR no longer changes, which
 * have no header of their own to hang a section under. */
const OUTDATED_ELSEWHERE = "Outdated · files this PR no longer changes";

// Where the store keeps the Diff's choices between runs.
/** The owner's view: `split` or `stacked`. */
export const DIFF_VIEW_SETTING = "tui.diff.view";
/** Whether the tree shows: `shown` or `hidden`. */
export const DIFF_TREE_SETTING = "tui.diff.tree";
/** Whether lines wrap: `on` or `off`. */
export const DIFF_WRAP_SETTING = "tui.diff.wrap";
/** The tree's width in columns; nothing under it is the tree's own share of the Diff. */
export const DIFF_TREE_WIDTH_SETTING = "tui.diff.treeWidth";

/** The values each key takes, and the only ones the store is asked to keep under it. */
const CHOICES = {
  [DIFF_VIEW_SETTING]: ["split", "stacked"],
  [DIFF_TREE_SETTING]: ["shown", "hidden"],
  [DIFF_WRAP_SETTING]: ["on", "off"],
} as const;

/** What the Diff remembers, key by key: one of a key's choices. */
type DiffSettings = { [K in keyof typeof CHOICES]: (typeof CHOICES)[K][number] };

/** The part of the store the Diff's choices are kept in. */
export type DiffSettingStore = Pick<Store, "setting" | "putSetting">;

/** The settings of a view made without a store: its choices last as long as it does. */
const ownSettings = (): DiffSettingStore => {
  const kept = new Map<string, string>();
  return { setting: (key) => kept.get(key) ?? null, putSetting: (key, value) => void kept.set(key, value) };
};

/** Writes a choice the owner made, so every view and the next run show it. */
const remember = <K extends keyof DiffSettings>(view: DiffView, key: K, value: DiffSettings[K]): void => view.settings.putSetting(key, value);

/** The owner's choice under `key`, or null when they have made none. */
const choiceOf = <K extends keyof typeof CHOICES>(settings: Pick<DiffSettingStore, "setting">, key: K): (typeof CHOICES)[K][number] | null =>
  oneOf<(typeof CHOICES)[K][number]>(settings.setting(key), CHOICES[key]);

/** Whether the Files tree shows: the owner's choice, and shown until they make one. */
export const treeShownIn = (settings: Pick<DiffSettingStore, "setting">): boolean => choiceOf(settings, DIFF_TREE_SETTING) !== "hidden";

/** The tree's columns: its share of the Diff until the owner sets one, never so narrow the tree
 * has fewer than `TREE_MIN` columns or so wide the patch has fewer than `PATCH_MIN`. */
const TREE_SHARE = 30;
const TREE_MIN = 20;
const PATCH_MIN = 40;

/** One remembered value, narrowed to what its key takes: anything else is as if nothing was kept. */
function oneOf<T extends string>(value: string | null | undefined, allowed: readonly T[]): T | null {
  return (allowed as readonly string[]).includes(value ?? "") ? (value as T) : null;
}

/** The tree's width the store remembers, or null when it keeps nothing the Diff can hold: a value
 * that is no count of columns, or none at all, is the tree's share. */
const rememberedWidth = (value: string | null | undefined): number | null =>
  typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : null;

/** The tree's width the settings keep, or null for its share. */
export const treeWidthIn = (settings: Pick<DiffSettingStore, "setting">): number | null => rememberedWidth(settings.setting(DIFF_TREE_WIDTH_SETTING));

/** The tree's columns out of `columns` of Diff: a width the owner set, or the share the tree draws
 * with until they set one, kept within what the two panes need. */
const treeColumns = (columns: number, width: number | null): number =>
  Math.max(TREE_MIN, Math.min(columns - 1 - PATCH_MIN, width ?? Math.floor(((columns - 1) * TREE_SHARE) / 100)));

/** The columns the tree takes out of a Diff `columns` wide, for a stored width value: what the wide
 * pages use for their left column at about the width of the Diff's own file tree. */
export const treeColumnsFor = (columns: number, setting: string | null | undefined): number =>
  treeColumns(columns, rememberedWidth(setting));

/** A changed file with its patch read once, when the view is made. */
export interface DiffFile {
  file: ChangedFile;
  rows: Row[];
}

/** Where a `z` chord puts the cursor's line on the pane: at its top, its centre, or its last row. */
type Anchor = "top" | "centre" | "bottom";

/** The lines a selection holds: the row `V` started it at, and the row `j` and `k` have taken it to. A
 * selection never leaves the hunk it started in, so both ends are rows of one patch. */
interface Selection {
  anchor: number;
  at: number;
  /** The layout of the rows it names, as `rowChoices` says it: at another one, they are other rows. */
  laid: string;
}

/** Writes a Note on the draft's lines and Anchor: the store's `createNote`, which owns the refusals. */
export type NoteWriter = (draft: NoteDraft, body: string) => NoteWrite;

/**
 * What the Diff's box keys ask of the Notes module, handed in by the page as a whole: `src/notes.ts`
 * owns who may write what and the refusals, and the store holds the rows. This module never reads
 * Notes from the store itself.
 */
export interface NoteActions {
  /** Whether the page's repository is still one of the owner's Tracked Repositories: a box left open
   * across an untrack has no row left to write, and says so rather than asking the store. */
  tracked: () => boolean;
  write: NoteWriter;
  /** Answers a Note, as the owner at the keyboard: `fv` writes the agent's replies. */
  reply: (note: number, body: string) => NoteAnswer;
  editNote: (note: number, body: string) => NoteWrite;
  editReply: (reply: number, body: string) => NoteWrite;
  deleteNote: (note: number) => NoteWrite;
  deleteReply: (reply: number) => NoteWrite;
  resolve: (note: number) => NoteAnswer;
  reopen: (note: number) => NoteAnswer;
}

/** The row `d` has asked to delete, while its answer waits: a Note, or one reply under it. */
interface DeleteTarget {
  note: number;
  /** The reply's id, or null for the Note itself. */
  reply: number | null;
}

/** Where the keys are in one pane: the row the cursor is on, the first row on screen, and how many
 * rows one `d` or `u` moves through, which the draw sets from the pane's height. */
interface Scroll {
  cursor: number;
  top: number;
  page: number;
  /** Where the cursor's line lands on the next draw, which moves the scroll for it and clears this:
   * a `z` chord asks for a spot, and only the draw knows the pane's height and each line's. */
  anchor: Anchor | null;
}

/** The Diff's state: the scope it shows, its files, what is folded where, and where the keys are. */
export interface DiffView {
  /** What changes this Diff shows: the whole pull request, or one commit. */
  scope: DiffScope;
  /** The Code tab commit's section above its files, when this Diff has one. */
  commitSection: CommitSection | null;
  files: DiffFile[];
  /** Paths whose patch is folded in the diff, so only the file's header line shows. */
  folded: Set<string>;
  /** Folder paths folded in the tree. */
  closed: Set<string>;
  /** Which side takes the keys. */
  focus: "tree" | "diff";
  /** Where the keys are in the tree, whose rows are the files under their folders. */
  tree: Scroll;
  /** Where the keys are in the diff, whose lines are the file headers and their patches. */
  diff: Scroll & Followed;
  /** The line each row of the patch pane drew last, and whether the pane drew all of that line: what a
   * click reads. */
  onRows: { line: number; whole: boolean }[];
  /** The PR's Notes and inline GitHub Comments, placed by `src/notes.ts` and drawn under their lines. */
  boxes: Box[];
  /** The patch's line the tree's cursor last followed; null while the tree has the keys. */
  followed: string | null;
  /** The lines a Note is being written on, while `V` holds a selection: the row it started at, and the
   * row it reaches now. `j` and `k` move that end inside the hunk it started in. */
  selection: Selection | null;
  /** The Note being written, while `c` has the composer over the pane: it holds every key until it
   * saves the body or throws it away. */
  composer: Composer | null;
  /** What a write said, which the page takes as its footer's last words and then clears. */
  notice: string | null;
  /** What the Diff writes Notes through, from `src/notes.ts`; null without one, and then `c` and the
   * box's keys act on nothing. */
  notes: NoteActions | null;
  /** The row `d` asked to delete: `y` deletes it and any other key leaves it as it stands. */
  deleting: DeleteTarget | null;
  /** The commit a Note's right side is anchored to — the PR's head, or the commit this Diff shows —
   * since that is what says later whether the lines it was written on still stand. Null without one,
   * and then `c` writes nothing. */
  head: string | null;
  /** The Anchor a Note's old side takes — the PR's base, or the parent of the commit this Diff shows.
   * Null when the commit has no parent, and then `c` writes nothing on its old side. */
  oldAnchor: string | null;
  /** The box a write just put in the Diff — `n12` — which the next draw puts the cursor on: the boxes
   * arrive with the page's next read of the store, so a view that just wrote does not hold it yet. */
  revealNote: string | null;
  /** Whether the tree is on screen at all, as the page's `F` last left it: read from the settings
   * each time, like `wrap` and `split`, since a page over this one can change them. */
  readonly treeShown: boolean;
  /** Where the last draw put the Diff: the box its Note composer opens over. Null until the Diff
   * has drawn. */
  area: Rect | null;
  /** Whether long lines wrap under their code column instead of running off the edge, as `w` last
   * left it. */
  readonly wrap: boolean;
  /** The first code column on screen: `h`/`l` move it, `0` comes back, and wrapping keeps it at
   * none, since a wrapped line shows every column it has. */
  left: number;
  /** The PR's repository and the commit its head is at, which `o`/`y` name a line at; null without
   * them, and then those keys say nothing. */
  repo: string | null;
  commit: string | null;
  /** The owner's view once they have pressed `s`: true Split, false Stacked, null to let the
   * pane's width decide. */
  readonly split: boolean | null;
  /** Whether the last draw's patch had the columns Split takes when the owner has chosen no view. */
  roomy: boolean;
  /** Which view is up, the owner's or the width's, so `s` flips it without knowing the pane's width. */
  readonly showsSplit: boolean;
  /** Where the owner's choices are kept: the store's settings, or the view's own without a store. */
  settings: DiffSettingStore;
  /** A `z` that `z`, `space` or `enter` makes a chord: where the cursor's line then goes. */
  halfZ: boolean;
}

/** What the page gives the Diff: the settings the owner's choices are kept in, the PR's place on
 * GitHub, which the links name, and its Comments. */
export interface DiffOptions {
  /** The owner's choices, by `DIFF_VIEW_SETTING`, `DIFF_TREE_SETTING` and `DIFF_WRAP_SETTING`.
   * Anything else under one, or nothing at all, is the default: the width decides the view, the tree
   * shows, and lines are cut at the pane's edge. */
  settings?: DiffSettingStore;
  /** The PR's repository, `owner/name`, and the commit its head is at: what a link to the cursor's
   * line names. Either missing, `o`/`y` say nothing. */
  repo?: string | null;
  commit?: string | null;
  /** The PR's Comments as `commentsOn` placed it: what the Diff draws under its lines as boxes. */
  comments?: readonly DiffComment[];
  /** The PR's head commit, and what the Diff writes Notes through: without both, `c` writes nothing. */
  head?: string | null;
  /** The Anchor a Note's old side takes; defaults to the PR's base. */
  oldAnchor?: string | null;
  notes?: NoteActions | null;
  /** The Code tab commit's section drawn above the files, with the rows its open commit laid out. */
  section?: CommitSection | null;
}

/** The choices that say which rows the patch draws and how many each takes. */
const rowChoices = (view: DiffView): string => `${view.showsSplit} ${view.wrap}`;

/**
 * Brings what the view holds in step with its settings, which a page over this one may have changed:
 * the keys leave a hidden tree, and a selection ends when the rows it names are laid out another way.
 * Every way into the Diff, a draw or a key, goes through it first.
 */
function followSettings(view: DiffView): void {
  if (view.focus === "tree" && !view.treeShown) view.focus = "diff";
  if (view.selection !== null && view.selection.laid !== rowChoices(view)) view.selection = null;
}

/** A view of a scope's changed files: the tree open at the top, the first file's patch under it. */
export function createDiffView(scope: DiffScope, files: readonly ChangedFile[], options: DiffOptions = {}): DiffView {
  const folded = new Set<string>();
  const entries = files.map((file): DiffFile => {
    // A file that does not start open is folded.
    if (!startsOpen(file)) folded.add(file.path);
    return { file, rows: file.patch ? parsePatch(file.patch) : [] };
  });
  const settings = options.settings ?? ownSettings();
  return {
    scope,
    commitSection: options.section ?? null,
    files: entries,
    folded,
    closed: new Set(),
    // A hidden tree takes no keys, so the diff has them from the first draw.
    focus: treeShownIn(settings) ? "tree" : "diff",
    tree: { cursor: 0, top: 0, page: 5, anchor: null },
    diff: { cursor: 0, top: 0, page: 5, anchor: null },
    onRows: [],
    boxes: boxesOf(options.comments ?? []),
    selection: null,
    followed: null,
    composer: null,
    notice: null,
    notes: options.notes ?? null,
    deleting: null,
    head: options.head ?? null,
    oldAnchor: options.oldAnchor === undefined ? BASE_ANCHOR : options.oldAnchor,
    revealNote: null,
    get treeShown() {
      return treeShownIn(settings);
    },
    area: null,
    get wrap() {
      return choiceOf(settings, DIFF_WRAP_SETTING) === "on";
    },
    left: 0,
    repo: options.repo ?? null,
    commit: options.commit ?? null,
    get split() {
      const chosen = choiceOf(settings, DIFF_VIEW_SETTING);
      return chosen === null ? null : chosen === "split";
    },
    roomy: false,
    get showsSplit() {
      return this.split ?? this.roomy;
    },
    settings,
    halfZ: false,
  };
}

/**
 * Puts the Diff where a review thread points: the file's patch unfolded, with the cursor on the line
 * the thread names. A line the patch no longer shows — an outdated thread, or one GitHub resolved
 * outside the shown hunks — takes the cursor to the file's header instead, and a file the PR no
 * longer changes leaves it at the top.
 */
export function revealLine(view: DiffView, path: string, line: number): void {
  view.focus = "diff";
  // A selection is the lines the owner had picked: a jump to a thread's line is not one of them, and a
  // question about a box is about a row the cursor is leaving.
  view.selection = null;
  view.deleting = null;
  const at = view.files.findIndex((entry) => entry.file.path === path);
  if (at < 0) {
    release(view.diff);
    view.diff.cursor = 0;
    view.diff.top = 0;
    return;
  }
  release(view.diff);
  view.folded.delete(path);
  const lines = diffLines(view);
  const header = lines.findIndex((each) => each.kind === "file" && each.entry.file.path === path);
  let cursor = Math.max(0, header);
  // The row the thread's line is on, when the patch still shows it: an add's new number, or a
  // context line's. A line the hunks skip, or one only removed, falls back to the file's header.
  for (let i = header + 1; i < lines.length; i += 1) {
    const each = lines[i]!;
    if (each.kind === "file") break;
    const rows = each.kind === "row" ? [each.row] : each.kind === "pair" ? [each.left, each.right] : [];
    if (!rows.some((row) => row !== null && row.new === line)) continue;
    cursor = i;
    break;
  }
  view.diff.cursor = cursor;
  view.diff.top = cursor;
}

/** A diff line as drawn: a file's header, one patch row across the pane, the two cells of a pair from
 * `pairRows`, one stop of a box of the pull request's Comments, or one line of the code an outdated box
 * was written on. */
type Line =
  | { kind: "commit"; row: CommitLine }
  | { kind: "file"; entry: DiffFile }
  | { kind: "row"; row: Row }
  | { kind: "pair"; left: Row | null; right: Row | null }
  | { kind: "box"; box: Box; at: number }
  | { kind: "quote"; row: Row };

/** A diff line that draws the patch: a file's header or one of its code rows, which a box is not and a
 * quote's code answers for on its own. */
type PatchLine = Exclude<Line, { kind: "box" } | { kind: "quote" } | { kind: "commit" }>;

/** The lines the last draw showed, and what it showed them for: the files by identity, what was
 * folded, the view, and the boxes' own folds. `folded` is a set the keys change where it sits, so
 * what it holds — not the set itself — is what says the lines changed. */
let drawn: { files: DiffFile[]; folded: string; split: boolean; boxes: Box[]; boxFolds: string; section: readonly CommitLine[] | null; lines: Line[] } | null = null;

/** How many line lists this module has built, one per change of the files, the fold or the view: a
 * frame that redraws what the one before it drew builds none. */
let lineLists = 0;

/** The line lists built so far, which `diff-view.test.ts` counts to tell a frame that redraws from one
 * that rebuilds the whole patch: a clock would only say how fast the machine is. */
export const builtLineLists = (): number => lineLists;

/** The lines a box takes: one stop per entry, or the one row a folded box shows. */
function pushBox(lines: Line[], box: Box): void {
  if (box.folded) lines.push({ kind: "box", box, at: 0 });
  else box.entries.forEach((_, at) => lines.push({ kind: "box", box, at }));
}

/** Where an outdated box was written: its line or its lines, with the path when nothing above the box
 * names the file — the Diff's tail section, or a GitHub Comment, which shows no code of its own. */
function anchorOf(box: Box, named: boolean): string {
  const { firstLine, lastLine, kind, path, anchor } = box.comment;
  const lines = linesNamed(firstLine, lastLine);
  const where = named && kind === "note" ? lines : `${path} · ${lines}`;
  if (kind !== "note" || anchor === null || anchor === BASE_ANCHOR || anchor === WORKING_TREE_ANCHOR) return where;
  return `${where} · ${anchor.slice(0, 7)}`;
}

/**
 * An Outdated section's lines: its heading, then every outdated block — where it was written, the code a
 * Note kept of it, and its box, whose rows the cursor stops on as it stops on an inline box's. `named`
 * says whether the header above the section names the file, so only the Diff's tail section names each
 * path itself.
 */
function pushOutdated(lines: Line[], boxes: readonly Box[], named: boolean): void {
  if (!boxes.length) return;
  lines.push({ kind: "row", row: { kind: "note", old: null, new: null, text: named ? OUTDATED : OUTDATED_ELSEWHERE } });
  for (const box of boxes) {
    lines.push({ kind: "row", row: { kind: "note", old: null, new: null, text: anchorOf(box, named) } });
    // A Note kept the text of the lines it was written on; a GitHub Comment's are GitHub's, which the
    // Diff does not read, so its anchor above stands for them.
    box.comment.lines.forEach((text, at) =>
      lines.push({ kind: "quote", row: { kind: "ctx", old: box.comment.side === "old" ? box.comment.firstLine + at : null, new: box.comment.side === "new" ? box.comment.firstLine + at : null, text } }),
    );
    pushBox(lines, box);
  }
}

/**
 * The diff's lines, top to bottom: every file's header, then its patch unless it is folded, each patch
 * row followed by the boxes that end on it. Split draws the same patch as pairs, so the keys move over
 * what the draw shows. The list is kept for the next frame while nothing it is built from changes.
 */
function diffLines(view: DiffView): Line[] {
  const folded = [...view.folded].join("\u0000");
  const boxFolds = view.boxes.map((box) => (box.folded ? "1" : "0")).join("");
  if (
    drawn?.files === view.files &&
    drawn.folded === folded &&
    drawn.split === view.showsSplit &&
    drawn.boxes === view.boxes &&
    drawn.boxFolds === boxFolds &&
    drawn.section === (view.commitSection?.rows ?? null)
  ) {
    return drawn.lines;
  }
  const lines: Line[] = [];
  if (view.commitSection !== null) {
    for (const row of view.commitSection.rows) lines.push({ kind: "commit", row });
  }
  for (const entry of view.files) {
    lines.push({ kind: "file", entry });
    if (view.folded.has(entry.file.path)) continue;
    const boxes = view.boxes.filter((box) => box.comment.path === entry.file.path);
    // The boxes a drawn line closes under: the ones whose last line, on their own side, it shows.
    const under = (numbers: { old: number | null; new: number | null }): void => {
      for (const box of boxes) {
        const { outdated, side, lastLine } = box.comment;
        if (!outdated && numbers[side] === lastLine) pushBox(lines, box);
      }
    };
    if (!entry.rows.length) {
      lines.push({ kind: "row", row: { kind: "note", old: null, new: null, text: NO_PATCH } });
    } else if (!view.showsSplit) {
      for (const row of entry.rows) {
        lines.push({ kind: "row", row });
        under(row);
      }
    } else {
      for (const pair of pairRows(entry.rows)) {
        if ("full" in pair) {
          lines.push({ kind: "row", row: pair.full });
          under(pair.full);
        } else {
          lines.push({ kind: "pair", left: pair.left, right: pair.right });
          under({ old: pair.left?.old ?? null, new: pair.right?.new ?? null });
        }
      }
    }
    pushOutdated(lines, boxes.filter((box) => box.comment.outdated), true);
  }
  // Outdated Comments on a file this PR no longer changes has no header to hang a section under: it
  // gets the Diff's own, at the end.
  const changed = new Set(view.files.map((entry) => entry.file.path));
  pushOutdated(lines, view.boxes.filter((box) => box.comment.outdated && !changed.has(box.comment.path)), false);
  lineLists++;
  drawn = {
    files: view.files,
    folded,
    split: view.showsSplit,
    boxes: view.boxes,
    boxFolds,
    section: view.commitSection?.rows ?? null,
    lines,
  };
  return lines;
}

/**
 * The line the pane starts at when the cursor's line sits where `anchor` asks: the rows its own line
 * leaves over go above it, whole lines only, so a line taller than the pane keeps its top. Rows are
 * counted with `heightOf`, so a wrapped line takes the ones it does.
 */
function anchoredTop(heightOf: (index: number) => number, cursor: number, height: number, anchor: Anchor): number {
  const spare = Math.max(0, height - heightOf(cursor));
  const above = anchor === "top" ? 0 : anchor === "bottom" ? spare : Math.floor(spare / 2);
  let top = cursor;
  let rows = 0;
  while (top > 0) {
    const each = heightOf(top - 1);
    if (rows + each > above) break;
    rows += each;
    top -= 1;
  }
  return top;
}

/**
 * Keeps a pane's cursor on a line and its lines in view: `heightOf(i)` is how many rows line `i`
 * takes, and the cursor's line stays whole while it fits the pane. The draw's own clamp, so a key
 * never needs to know how tall the pane is. The heights are asked for only where the answer moves the
 * pane, never for the whole patch: a line is wrapped when it is asked about.
 */
function settle(scroll: Scroll, heightOf: (index: number) => number, count: number, height: number, place = (follow: () => number): number => follow()): void {
  scroll.cursor = clamp(scroll.cursor, Math.max(0, count - 1));
  scroll.top = place(() => cursorTop(scroll, heightOf, count, height));
  scroll.page = pageOf(height);
}

/** The top line that keeps the cursor's line in view, after any `z` chord. */
function cursorTop(scroll: Scroll, heightOf: (index: number) => number, count: number, height: number): number {
  const last = Math.max(0, count - 1);
  // A `z` chord says where the cursor's line goes; the clamps below keep it inside the patch, so a
  // key at the start or the end of it leaves no empty rows the frame would have to draw.
  const anchor = scroll.anchor;
  scroll.anchor = null;
  if (anchor !== null) scroll.top = anchoredTop(heightOf, scroll.cursor, height, anchor);
  if (scroll.cursor < scroll.top) scroll.top = scroll.cursor;
  // The cursor's line stays whole, so the sum runs from it back up until the pane is full: a jump to
  // the far end adds up a pane of lines instead of every line it flew over.
  let top = scroll.top;
  for (let i = scroll.cursor, sum = 0; i >= scroll.top && i < count; i--) {
    sum += heightOf(i);
    if (sum > height) {
      top = Math.min(i + 1, scroll.cursor);
      break;
    }
  }
  // Filling the pane from the bottom keeps a line or two of what came before in sight, right up to
  // the first one. Every line takes a row at least, so a pane with fewer rows than the lines from
  // `top` on holds none of them: only a pane that could hold them all is worth measuring for.
  if (top > 0 && last - top + 2 <= height) {
    let rest = 0;
    for (let i = top; i < count; i++) rest += heightOf(i);
    while (top > 0) {
      const above = heightOf(top - 1);
      if (rest + above > height) break;
      top--;
      rest += above;
    }
  }
  return top;
}

/**
 * The counts a row carries, `+85 −12`, drawn at the pane's right edge in the added and removed
 * colours. Returns the column they start at, or the pane's right edge when there is no room for
 * them, so the label beside them knows where it has to stop.
 */
function drawCounts(frame: Frame, inner: Rect, y: number, added: number, removed: number, tone: (input: StyleInput) => number): number {
  const adds = `+${added}`;
  const dels = `−${removed}`;
  const x = inner.x + inner.columns - (widthOf(adds) + 1 + widthOf(dels));
  if (x < inner.x) return inner.x + inner.columns;
  text(frame, x, y, adds, tone({ fg: palette().tone.ok }), inner);
  text(frame, x + widthOf(adds) + 1, y, dels, tone({ fg: palette().tone.bad }), inner);
  return x;
}

/** Where a page puts the Diff's two panes: the box the Diff spans, and the rects the page chose
 * for the Files tree and the patch. */
export interface DiffPanes {
  /** The box the Diff spans: the box its Note composer opens over. */
  area: Rect;
  /** The tree's rect when its pane draws, or null while it is hidden or folded. */
  tree: Rect | null;
  /** The patch's rect. */
  patch: Rect;
  /** The File jump's marks while one is open. */
  marks?: TreeMarks | null;
}

/** Draws the Files tree and the patch in the rects a page chose for them, recording the box the
 * Diff spans for its Note composer. */
export function drawDiffPanes(
  frame: Frame,
  panes: DiffPanes,
  view: DiffView,
  theme: Theme,
  now: number,
  title: PaneTitle,
  log?: PaneSink,
  focused = true,
  treeTitle?: PaneTitle,
): void {
  // The composer opens over the area the page gives the Diff, not over either pane the page chose
  // inside it.
  view.area = panes.area;
  followSettings(view);
  if (panes.tree !== null) drawDiffTree(frame, panes.tree, view, log, focused, treeTitle, panes.marks);
  drawPatch(frame, panes.patch, view, theme, now, title, log, focused);
}

const fileTree = (view: DiffView): TreeNode<DiffFile>[] => buildTree(view.files.map((entry) => ({ path: entry.file.path, entry })));

/** The tree's rows as the Diff asks for them: its changed files built into a tree and folded folders
 * left out. */
function treeRows(view: DiffView): TreeRow<DiffFile>[] {
  return rowsOf(fileTree(view), view.closed);
}

/** The tree a File jump searches: the Diff's own, with the folds and the cursor its keys move. */
export const jumpFiles = (view: DiffView): JumpFiles => {
  const tree = fileTree(view);
  return {
    tree,
    closed: view.closed,
    scroll: view.tree,
    rows: () => rowsOf(tree, view.closed),
    fold: (folders) => void refold(view.closed, folders),
  };
};

/** One tree row as the file writes it: a folder by its chain and whether it is folded, a file by its
 * whole path and the counts beside it, and how many of its Notes are still open. */
const treeRowOf = (node: TreeNode<DiffFile>, notes: number, folded: boolean): PaneRow =>
  node.kind === "folder"
    ? [`${node.label}/`, folded ? "folded" : "open"]
    : [node.entry.file.path, `+${node.entry.file.additions} −${node.entry.file.deletions}`, ...(notes > 0 ? [`notes ${notes}`] : [])];

/** A click on the patch pane's row `row`, counted from its top: the cursor goes to the line drawn
 * there. The view stays where it is for a line it shows whole, and else moves as a key would. */
export function clickPatch(view: DiffView, row: number): ClickedRow | null {
  const on = view.onRows[row];
  if (on === undefined) return null;
  release(view.diff);
  view.diff.held = on.whole;
  view.diff.cursor = on.line;
  const clicked = rowWords(view, on.line);
  const drag = isCode(diffLines(view)[on.line]!) ? { drag: lineDrag(on.line, clicked) } : {};
  return { row: clicked, again: "enter", ...drag };
}

/** The line `at` of the patch and every line there is: the same words only while no line has moved. */
const rowWords = (view: DiffView, at: number): string => JSON.stringify([at, diffLines(view).map(lineWords)]);

/**
 * A drag from the code line `from`, `pressed` being its row's words at the press: once the pointer
 * reaches another line it holds the Selection `V` makes there, whose free end follows the pointer. A
 * release back on `from` leaves no Selection, as a click does.
 */
function lineDrag(from: number, pressed: string): RowDrag {
  let selecting = false;
  return (view, row, released) => {
    const under = view.onRows[clamp(row, view.onRows.length - 1)]?.line;
    if (under === undefined) return null;
    if (!selecting) {
      if (under === from) return "click";
      if (rowWords(view, from) !== pressed) return null;
      view.diff.cursor = from;
      selecting = startSelection(view);
    }
    if (view.selection === null) return null;
    selectTo(view, under);
    if (under !== view.selection.anchor) return "selection";
    if (released) view.selection = null;
    return "click";
  };
}

/** The file and line the patch's cursor is on, the same words through a read that moves its row. */
const patchLine = (view: DiffView): string => {
  const lines = diffLines(view);
  const at = clamp(view.diff.cursor, lines.length - 1);
  const line = lines[at];
  return JSON.stringify([fileAt(lines, at)?.file.path, line === undefined ? null : lineWords(line)]);
};

/** One wheel report over the tree moves its cursor one row, -1 up and 1 down, as `j` and `k` do. */
export function wheelTree(view: DiffView, ticks: number): void {
  view.tree.cursor = clamp(view.tree.cursor + ticks, treeRows(view).length - 1);
}

/** What one line of the patch is, short of where it is drawn: enough to tell that the lines changed. */
const lineWords = (line: Line): unknown => {
  if (line.kind === "file") return line.entry.file.path;
  if (line.kind === "box") return [line.box.comment.id, line.at, line.box.folded];
  return line;
};

/** A click on the tree pane's row `row`, counted from its top, where the counts stand: the cursor goes
 * to the tree's row drawn there. */
export function clickTree(view: DiffView, row: number): ClickedRow | null {
  return row < 1 ? null : clickTreeRow(treeRows(view), view.tree, view.closed, view.tree.top + row - 1);
}

/** Draws only the Files tree in the rect a page chose, for a page that shows it beside a pane that
 * is not the Diff. */
export function drawDiffTree(frame: Frame, rect: Rect, view: DiffView, log?: PaneSink, pageFocused = true, titleOverride?: PaneTitle, marks?: TreeMarks | null): void {
  const { styles } = frame;
  const focused = pageFocused && view.focus === "tree";
  const title: PaneTitle = titleOverride ?? { number: "4", words: "Files" };
  const words = paneTitleWords(title);
  const hint = typeof title === "string" ? null : "number" in title ? title.number : null;
  const inner = drawPane(frame, rect, { title: hint === null ? title : words, ...(hint === null ? {} : { hint }), focused });
  // The tree is a pane of its own, its name on the box's top border and the counts under it: the rows
  // a Debug comment reads are the tree's own, so the counts row is the box's, not a row of its own.
  log?.open("tree", rect, { bd: "s", t: words });
  if (inner.columns <= 0 || inner.rows <= 0) return;

  // The tree's name sits on the box's top border; the whole Diff's counts keep the row under it.
  const added = view.files.reduce((sum, entry) => sum + entry.file.additions, 0);
  const removed = view.files.reduce((sum, entry) => sum + entry.file.deletions, 0);
  drawCounts(frame, inner, inner.y, added, removed, (input) => styles.style(input));

  // The Notes each file still has open, which its row counts beside the name: a resolved Note is
  // handled, and a GitHub Comment is GitHub's to answer, so neither is counted.
  const open = new Map<string, number>();
  for (const box of view.boxes) {
    if (!openNote(box.comment)) continue;
    open.set(box.comment.path, (open.get(box.comment.path) ?? 0) + 1);
  }

  const rows = treeRows(view);
  // While the patch has the keys, the tree marks the file the patch's cursor is in: a cursor that
  // moved, or keys that left the tree, take the tree's cursor there, and the draw's own `settle` keeps
  // it in sight. The wheel moves the tree's cursor alone, so it stays while the patch's line does.
  const line = focused ? null : patchLine(view);
  if (line !== null && line !== view.followed) followPatch(view, rows);
  view.followed = line;
  const height = Math.max(0, inner.rows - 1);
  settle(view.tree, () => 1, rows.length, height);
  const notesOn = (node: TreeNode<DiffFile>): number => (node.kind === "file" ? (open.get(node.entry.file.path) ?? 0) : 0);
  drawTreeRows(frame, inner, rows, view.closed, view.tree, inner.y + 1, height, focused, {
    marks,
    counts: (frame, inner, y, node, tone) => drawCounts(frame, inner, y, node.entry.file.additions, node.entry.file.deletions, tone),
    note: (node) => {
      const noted = notesOn(node);
      return noted > 0 ? ` · ${noted}` : "";
    },
    row: (node, folded) => log?.line(treeRowOf(node, notesOn(node), folded)),
  });
  // The cursor and the scroll the tree's keys stand on, as the file writes them.
  log?.at({ cur: view.tree.cursor, sc: view.tree.top });
  // The rows the tree's scroll leaves past it either way go in the box's own borders, beside the title
  // they carry: a tree's row never wraps, so here a row is one row.
  drawPaneMarks(frame, rect, { title: words, above: view.tree.top, below: Math.max(0, rows.length - view.tree.top - height) });
}

/**
 * One patch line as the file writes it: a file's path and counts, a hunk's or a note's own text, a
 * code row's numbers and the text the pane shows — a Split line's two cells side by side — or a box's
 * author, with the Comment mark on a row a box covers as `note`. A row the pane cuts at its edge
 * carries its whole text beside it, so what the cut took is not lost.
 */
function patchLineOf(line: Exclude<Line, { kind: "commit" }>, view: DiffView, wrap: boolean, boxes: readonly Box[], columns: readonly number[]): { row: PaneRow; cut?: string } {
  if (line.kind === "file") {
    const file = line.entry.file;
    return { row: [file.path, `+${file.additions} −${file.deletions}`, ...(view.folded.has(file.path) ? ["folded"] : [])] };
  }
  if (line.kind === "box") {
    const entry = line.box.entries[line.at];
    return { row: ["box", entry === undefined ? "" : ownerWrote(entry.author) ? "you" : entry.author, ...(line.box.folded ? ["folded"] : [])] };
  }
  if (line.kind === "row" && (line.row.kind === "hunk" || line.row.kind === "note")) return { row: line.row.text };
  // What the pane shows of a side's text: the whole line while the rows wrap, the stretch past `left`
  // cut to the side's own column otherwise.
  const shown = (cell: Row | null, slot: number): { text: string; cut?: string } => {
    if (cell === null) return { text: "" };
    if (wrap) return { text: cell.text };
    const text = cutCells(cell.text, view.left, columns[slot] ?? 0).text;
    return text === cell.text ? { text } : { text, cut: cell.text };
  };
  if (line.kind === "pair") {
    const left = shown(line.left, 0);
    const right = shown(line.right, 1);
    const marked = covers(boxes, "old", line.left?.old ?? null) || covers(boxes, "new", line.right?.new ?? null);
    const cut = [left.cut, right.cut].filter((each): each is string => each !== undefined);
    return {
      row: [line.left?.old ?? "", line.right?.new ?? "", left.text, right.text, ...(marked ? ["note"] : [])],
      ...(cut.length === 0 ? {} : { cut: cut.join(" ") }),
    };
  }
  const one = shown(line.row, 0);
  const marked = covers(boxes, "old", line.row.old) || covers(boxes, "new", line.row.new);
  return { row: [line.row.old ?? "", line.row.new ?? "", one.text, ...(marked ? ["note"] : [])], ...(one.cut === undefined ? {} : { cut: one.cut }) };
}

function totalsOf(files: readonly DiffFile[]): CommitTotals {
  let additions = 0;
  let deletions = 0;
  for (const { file } of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { files: files.length, additions, deletions };
}

/** The message rows a layout shows, which are always the first rows of the section. */
function messageRowCount(rows: readonly CommitLine[]): number {
  let count = 0;
  while (rows[count]?.role === "message") count++;
  return count;
}

/** Where a row in the section or the Diff lands when the rows above it are laid out again: the same
 * author, totals or blank row; a shown message row keeps its line; one the cut hides goes to the
 * `… more` row, and that row goes back to the first line it hid when `m` shows all; a Diff row keeps
 * its place below the section. */
function relayoutRow(at: number, before: readonly CommitLine[], after: readonly CommitLine[]): number {
  if (at >= before.length) return at + after.length - before.length;
  const old = before[at]!;
  if (old.role === "message") {
    const shown = messageRowCount(after);
    if (at < shown) return at;
    const more = after.findIndex((row) => row.role === "more");
    return more >= 0 ? more : Math.max(0, shown - 1);
  }
  if (old.role === "more") {
    const more = after.findIndex((row) => row.role === "more");
    return more >= 0 ? more : messageRowCount(before);
  }
  const same = after.findIndex((row) => row.role === old.role);
  return same >= 0 ? same : Math.max(0, after.length - 1);
}

/** Lays the commit's section out for the pane, keeping the cursor and scroll on the same row when
 * the rows above it change (a resize, `m`, or totals landing), and clamps a cursor left in the
 * section to the rows the section still has. */
function relayoutCommitSection(view: DiffView, columns: number, paneRows: number): void {
  const section = view.commitSection;
  if (section === null) return;
  const before = section.rows;
  const previous = layoutCommitSection(section, columns, paneRows, totalsOf(view.files));
  if (previous === null) return;
  const after = section.rows;
  if (after.length === previous) return;
  view.diff.cursor = Math.max(0, relayoutRow(view.diff.cursor, before, after));
  view.diff.top = Math.max(0, relayoutRow(view.diff.top, before, after));
  view.selection = null;
}

/** `m` on an open commit: shows the whole message, or cuts it to a third of the pane's rows again; false
 * when the message is short enough that `m` has nothing to do. */
export function toggleCommitMessage(view: DiffView): boolean {
  const section = view.commitSection;
  if (section === null || !toggleCommitSection(section)) return false;
  relayoutCommitSection(view, section.columns, section.paneRows);
  return true;
}

function drawPatch(
  frame: Frame,
  rect: Rect,
  view: DiffView,
  theme: Theme,
  now: number,
  title: PaneTitle,
  log?: PaneSink,
  pageFocused = true,
): void {
  const { styles } = frame;
  const focused = pageFocused && view.focus === "diff";
  // The code pane carries the tab's title, which the page builds: the Diff names itself no more than
  // any tab does, and the tree beside it keeps its own name.
  const words = paneTitleWords(title);
  const hint = typeof title === "string" ? null : "number" in title ? title.number : null;
  // One read of the choice a draw, handed to everything it draws: a row never asks for it again.
  const { wrap } = view;
  const inner = drawPane(frame, rect, { title: hint === null ? title : words, ...(hint === null ? {} : { hint }), focused });
  // The pane a Debug comment reads: its box and the tab's title over it, the rows under them.
  log?.open("patch", rect, { bd: "s", t: words, wrap });
  view.onRows = [];
  if (inner.columns <= 0 || inner.rows <= 0) return;

  // The owner's choice of view wins; with none, the pane's own width decides, and a width that turns
  // the view re-lays the rows a selection names as `s` does.
  view.roomy = rect.columns >= SPLIT_MIN_COLUMNS;
  followSettings(view);
  if (view.commitSection !== null) relayoutCommitSection(view, inner.columns, inner.rows);
  const lines = diffLines(view);
  // A Note the owner just wrote takes the cursor, under the rows it covers, on the first frame that
  // holds it: the page reads the store's boxes for this frame, so the box is in the list now.
  if (view.revealNote !== null) {
    const at = lines.findIndex((line) => line.kind === "box" && line.box.comment.id === view.revealNote);
    if (at >= 0) view.diff.cursor = at;
    release(view.diff);
    view.revealNote = null;
  }
  const numberColumns = numberColumnsOf(lines);
  const codes = codesOf(inner, view.showsSplit, numberColumns);
  const quotes = quotedCode(inner, numberColumns);
  keepWraps(codes);
  // A wrapped line shows every column it has, so there is nothing left to scroll to, and nothing
  // to measure the scroll's limit against.
  if (wrap) view.left = 0;
  // A line's rows are asked for as the draw needs them — from the top until the pane fills, and the
  // ones settle's range adds up — so a width change measures the pane and not the whole patch.
  const heightOf = (at: number): number => {
    heights++;
    const line = lines[at]!;
    if (line.kind === "commit") return 1;
    if (line.kind === "box") return boxHeight(line, frame, inner.columns, wrap, now);
    if (line.kind === "quote") return wrap ? wrappedRows(line.row, quotes.columns).length : 1;
    return wrap ? wrappedHeight(line, codes) : 1;
  };
  settle(view.diff, heightOf, lines.length, inner.rows, (follow) => followedTop(view.diff, lines.length, inner.rows, follow, heightOf));
  if (!wrap) view.left = clamp(view.left, leftLimit(lines, heightOf, view.diff.top, inner.rows, codes[0]?.columns ?? 0));

  const bottom = inner.y + inner.rows;
  const { focusBg, noteMark, selectBg, selectCursorBg, selectCursorInk, selectCursorNoteMark } = palette();
  // The rows a selection holds, both ends included: they take the yellow the owner is picking
  // lines on, and the row the keys are on takes the full Sunflower, so the range reads as one band with
  // the cursor in it. Outside a selection the cursor keeps the focus's band.
  const held: readonly [number, number] | null =
    view.selection === null ? null : [Math.min(view.selection.anchor, view.selection.at), Math.max(view.selection.anchor, view.selection.at)];
  // The rows of each file on the pane this frame: a large file's ink is read for them, and not for
  // every hunk it holds that the owner has scrolled past.
  const skip = view.diff.skip ?? 0;
  const shown = shownRows(lines, view.diff.top, skip + inner.rows, heightOf);
  // Each file's ink is asked for once a frame, with the rows it shows, not once a code line: the
  // frame's tokenising budget is one file's, not every line's.
  const inks = new Map<DiffFile, Ink | null>();
  const inkAt = (entry: DiffFile): Ink | null => {
    if (!inks.has(entry)) inks.set(entry, inkOf(frame, entry, shown.get(entry) ?? []));
    return inks.get(entry) ?? null;
  };
  // The boxes that cover each file's rows, which a code row's gutter asks: what says a line has a
  // Note or a GitHub Comment under it.
  const noted = new Map<DiffFile, Box[]>();
  const boxesAt = (each: DiffFile): Box[] => {
    const known = noted.get(each);
    if (known !== undefined) return known;
    const boxes = view.boxes.filter(
      (box) => !box.comment.outdated && !(box.comment.resolved && box.folded) && box.comment.path === each.file.path,
    );
    noted.set(each, boxes);
    return boxes;
  };
  // The file whose rows are drawn from the top: the pane may start past its header, which is why
  // the header is looked for above `top` and not only walked past.
  let entry = entryAt(lines, view.diff.top);
  let y = inner.y - skip;
  // The lines the walk drew, so the ones the pane leaves under it are the rest; the ones it leaves
  // over it are the `top` it started at. A line is one of them however many rows it wraps to.
  let through = view.diff.top;
  for (let i = view.diff.top; i < lines.length && y < bottom; i++) {
    const line = lines[i]!;
    const on = focused && i === view.diff.cursor;
    const tall = heightOf(i);
    const whole = y >= inner.y && y + tall <= bottom;
    for (let row = Math.max(y, inner.y); row < Math.min(y + tall, bottom); row++) view.onRows[row - inner.y] = { line: i, whole };
    // The band runs under every row the cursor's line takes, so a wrapped line says where it starts. A
    // selection's yellow stands over the row's own red or green band, the signs included, so the range is
    // as visible over changed lines as over context ones.
    const inSelection = held !== null && i >= held[0] && i <= held[1];
    const band = on ? (held === null ? focusBg : selectCursorBg) : inSelection ? selectBg : null;
    if (band !== null) paint(frame, { x: inner.x, y: Math.max(y, inner.y), columns: inner.columns, rows: Math.min(y + tall, bottom) - Math.max(y, inner.y) }, styles.style({ bg: band }));
    // The full Sunflower leaves the dark page's own ink unreadable, so the cursor's row in a selection
    // takes the dark ink the palette names for it: its numbers, its sign and its code alike.
    const ink = band === selectCursorBg ? selectCursorInk : null;
    const markInk = band === selectCursorBg ? selectCursorNoteMark : noteMark;
    const tone = (input: StyleInput): number =>
      styles.style({ ...input, ...(band === null ? {} : { bg: band }), ...(ink === null ? {} : { fg: ink }) });
    const codeDraw: CodeDraw = { codes, wrap, numberColumns, muted: theme.muted, bottom, tone, markInk };
    if (line.kind === "commit") {
      drawCommitRow(frame, inner, y, line.row, now, (muted) => (muted ? tone(theme.muted) : tone({})), log);
    } else {
      if (line.kind === "file") {
        entry = line.entry;
        drawFileHeader(frame, inner, line.entry, view.folded.has(line.entry.file.path), y, tone);
      } else if (line.kind === "box") drawBox(frame, inner, line, y, now, wrap, tone);
      else if (line.kind === "quote") drawQuote(frame, inner, line.row, view, y, codeDraw);
      else if (line.kind === "row" && (line.row.kind === "hunk" || line.row.kind === "note")) text(frame, inner.x, y, line.row.text, tone(theme.muted), inner);
      else drawCode(frame, inner, line, view, entry === null ? null : inkAt(entry), entry === null ? [] : boxesAt(entry), y, codeDraw);
      // The line as a Debug comment reads it, with the whole text of a row the pane cut at its edge.
      const encoded = patchLineOf(
        line,
        view,
        wrap,
        line.kind === "quote" || entry === null ? [] : boxesAt(entry),
        line.kind === "quote" ? [quotes.columns] : codes.map((code) => code.columns),
      );
      log?.line(encoded.row, encoded.cut);
    }
    y += tall;
    through = i + 1;
  }
  // The line the keys and the scroll stand at, as the file writes them.
  log?.at({ cur: view.diff.cursor, sc: view.diff.top });
  // What its scroll leaves over it and under it, in its own box's borders, beside the tab's title.
  drawPaneMarks(frame, rect, { title: words, above: view.diff.top + (skip > 0 ? 1 : 0), below: Math.max(0, lines.length - through) });
}

/**
 * The file the pane's top line is in: the last header above it, since the pane may start inside a
 * file and only a header says whose rows these are.
 */
function entryAt(lines: readonly Line[], top: number): DiffFile | null {
  let entry: DiffFile | null = null;
  for (let i = 0; i < top && i < lines.length; i++) {
    const line = lines[i]!;
    if (line.kind === "file") entry = line.entry;
  }
  return entry;
}

/**
 * The code rows each file has on the pane this frame: from `top` until the pane fills, the lines the
 * draw walks. The ink of a file is asked for these, so opening a 10,000-line file reads the pane's
 * own rows and not every hunk under them.
 */
function shownRows(lines: readonly Line[], top: number, height: number, heightOf: (index: number) => number): Map<DiffFile, Row[]> {
  const shown = new Map<DiffFile, Row[]>();
  let entry = entryAt(lines, top);
  let y = 0;
  for (let i = top; i < lines.length && y < height; i++) {
    const line = lines[i]!;
    if (line.kind === "file") {
      entry = line.entry;
    } else if (entry !== null) {
      const rows = line.kind === "row" ? [line.row] : line.kind === "pair" ? [line.left, line.right] : [];
      const code = rows.filter((row): row is Row => row !== null && (row.kind === "add" || row.kind === "del" || row.kind === "ctx"));
      if (code.length) {
        const into = shown.get(entry);
        if (into) into.push(...code);
        else shown.set(entry, code);
      }
    }
    y += heightOf(i);
  }
  return shown;
}

/**
 * The tokens a file's rows are drawn with, or null while the highlighter is still loading. A frame
 * asks only for the rows it shows: the ink it gets back may still be reading on, and then the frame
 * asks to be drawn again, as it does while the highlighter loads. A path nothing highlights asks for
 * nothing, since there is no answer to wait for.
 */
function inkOf(frame: Frame, entry: DiffFile, shown: readonly Row[]): Ink | null {
  const ink = inkFor(entry.file.path, entry.rows, shown);
  if (ink === null) {
    whenHighlighted(() => frame.redraw());
    return null;
  }
  if (ink.pending) frame.redraw();
  return ink;
}

/** One file's header line: its fold marker, its path, and the counts on the right. */
function drawFileHeader(frame: Frame, inner: Rect, entry: DiffFile, folded: boolean, y: number, tone: (input: StyleInput) => number): void {
  const file = entry.file;
  const countsX = drawCounts(frame, inner, y, file.additions, file.deletions, tone);
  const label = `${folded ? FOLD.closed : FOLD.open} ${file.path}`;
  text(frame, inner.x, y, truncate(label, Math.max(0, countsX - 1 - inner.x)), tone({ bold: true }), inner);
}

/** What a code line is drawn in: an added line takes the added band and a removed one the removed
 * band, behind the whole line and its number gutter alike; a context line keeps the pane's own. The
 * side's colour is what draws whatever the tokens do not cover, as the Diff drew before them. */
const rowInk = (row: Row): StyleInput =>
  row.kind === "add"
    ? { fg: palette().tone.ok, bg: palette().addBg }
    : row.kind === "del"
      ? { fg: palette().tone.bad, bg: palette().delBg }
      : {};

/** The stronger tint a changed line's number gutter takes, or undefined on a context line. */
const numberInk = (row: Row): Color | undefined =>
  row.kind === "add" ? palette().addNumberBg : row.kind === "del" ? palette().delNumberBg : undefined;

/** Where a code line's text goes on the pane, or on one side of Split: the column it starts at and
 * how many columns it takes. Both layouts leave the row's marker in the column before it. */
interface Code {
  x: number;
  columns: number;
}

/** The columns the line-number gutter takes: enough for the widest number the lines show, and never
 * fewer than `NUMBER_COLUMNS`. */
function numberColumnsOf(lines: readonly Line[]): number {
  let columns = NUMBER_COLUMNS;
  const see = (row: Row | null): void => {
    if (row === null) return;
    for (const number of [row.old, row.new]) {
      if (number !== null) columns = Math.max(columns, String(number).length);
    }
  };
  for (const line of lines) {
    if (line.kind === "row" || line.kind === "quote") see(line.row);
    else if (line.kind === "pair") {
      see(line.left);
      see(line.right);
    }
  }
  return columns;
}

/** The code's columns this draw has: Stacked's one past its two numbers, or Split's two, each past
 * its own line number. */
function codesOf(inner: Rect, showsSplit: boolean, numberColumns: number): Code[] {
  const cells = showsSplit ? split(inner, "columns", [-50, -50], 1) : [inner];
  const gutter = showsSplit ? numberColumns + 2 : 2 * numberColumns + 3;
  return cells.map((cell) => ({ x: cell.x + gutter, columns: Math.max(0, cell.columns - gutter) }));
}

/** The columns an Outdated section's quoted code draws in: the patch's own number gutter, in the
 * Stacked shape whatever view is up, since a section runs the pane's whole width. */
function quotedCode(inner: Rect, numberColumns: number): Code {
  const gutter = 2 * numberColumns + 3;
  return { x: inner.x + gutter, columns: Math.max(0, inner.columns - gutter) };
}

/** The wraps a draw keeps between frames: the code widths they were measured at, and each code
 * line's rows at those widths. A code line never changes, so the row is the key, and the breaks go
 * when a draw measures the code at other widths. */
let kept: { widths: string; rows: WeakMap<Row, Map<number, Stretch[]>> } = { widths: "", rows: new WeakMap() };

/** How many lines this module has measured for wrapping, one per line and width it broke: a draw
 * that breaks what the frame before it already broke shows here. */
let breaks = 0;

/** How many heights this module has asked a line for, one per ask: a draw that measures the pane it
 * shows says one number, and one that measures the whole patch says another. */
let heights = 0;

/** The heights asked for so far, which `diff-view.test.ts` counts to tell a draw proportional to the
 * pane from one proportional to the patch: a clock would only say how fast the machine is. */
export const measuredHeights = (): number => heights;

/** The lines measured for wrapping so far, which `diff-view.test.ts` counts to tell a break measured
 * once per width from one measured once per frame: a clock would only say how fast the machine is. */
export const measuredBreaks = (): number => breaks;

/** Starts the kept wraps over unless they are this draw's widths: a resized pane keeps the breaks of
 * the width it draws, and not of every width it has been. */
function keepWraps(codes: readonly Code[]): void {
  const widths = codes.map((code) => code.columns).join(",");
  if (widths === kept.widths) return;
  kept = { widths, rows: new WeakMap() };
}

/**
 * `row`'s text as the rows it takes when it wraps at `columns`: each broken at the last space
 * inside the columns, or at the exact column when there is none, as the owner asked, the space it
 * broke at dropped, a tab taking its four cells and a row allowed to break after one. A line that
 * fits is one row, and so is one with nothing on it: the diff draws a row for every line it shows.
 * Each row keeps the characters it was cut from and the character it starts at, so its tokens are
 * found in their own colours. A frame asks for these same rows twice over, once for the line's height
 * and once for what it draws, so one measurement serves both.
 */
function wrappedRows(row: Row, columns: number): Stretch[] {
  let widths = kept.rows.get(row);
  if (!widths) {
    widths = new Map();
    kept.rows.set(row, widths);
  }
  let rows = widths.get(columns);
  if (!rows) {
    breaks++;
    rows = wrapCells(row.text, columns);
    if (!rows.length) rows = [{ text: "", at: 0 }];
    widths.set(columns, rows);
  }
  return rows;
}

/** The rows a diff line takes when it wraps: one for a header or a hunk, and one per stretch of a
 * code line's text, a pair being as tall as its taller side. A box's rows are its own, which the draw
 * measures through `boxHeight`. */
function wrappedHeight(line: PatchLine, codes: readonly Code[]): number {
  if (line.kind === "file") return 1;
  if (line.kind === "row") return line.row.kind === "hunk" || line.row.kind === "note" ? 1 : wrappedRows(line.row, codes[0]?.columns ?? 0).length;
  const sides = [line.left, line.right];
  return Math.max(1, ...sides.map((row, slot) => (row ? wrappedRows(row, codes[slot]?.columns ?? 0).length : 0)));
}

/** The widest code text a diff line holds, in the terminal's cells: none for a header, a hunk or a
 * note. */
function codeWidth(line: Line): number {
  if (line.kind === "commit" || line.kind === "file" || line.kind === "box") return 0;
  if (line.kind === "quote") return cellsWidth(line.row.text);
  if (line.kind === "row") return line.row.kind === "hunk" || line.row.kind === "note" ? 0 : cellsWidth(line.row.text);
  return Math.max(cellsWidth(line.left?.text ?? ""), cellsWidth(line.right?.text ?? ""));
}
/**
 * The furthest the code can scroll: where the longest line on screen ends, less the columns there are
 * to show it in. A line longer than the pane keeps one column for the mark that says it goes on.
 */
function leftLimit(lines: readonly Line[], heightOf: (index: number) => number, top: number, height: number, columns: number): number {
  let widest = 0;
  for (let i = top, seen = 0; i < lines.length && seen < height; i++) {
    const line = lines[i]!;
    widest = Math.max(widest, codeWidth(line));
    seen += heightOf(i);
  }
  return widest <= columns ? 0 : widest - columns + 1;
}

/** A code line cut to show from column `left` on, with the sketch's marks saying more of it is off to
 * the left and to the right, each token in the colour its language gave it. */
function drawCut(frame: Frame, code: Code, row: Row, tokens: readonly Token[] | null, left: number, y: number, base: StyleInput, tone: (input: StyleInput) => number, muted: StyleInput, clip: Rect): void {
  if (code.columns <= 0) return;
  const head = left > 0 ? MORE_LEFT : "";
  const room = code.columns - head.length;
  if (room < 1) {
    text(frame, code.x, y, head, tone(base), clip);
    return;
  }
  const whole = cutCells(row.text, left, room);
  // The last column says the line goes on, so the text stops short of it.
  const body = whole.more ? cutCells(row.text, left, room - 1) : whole;
  if (head) text(frame, code.x, y, head, tone(base), clip);
  drawInked(frame, code.x + head.length, y, body, tokens, tone, base, muted, clip);
  if (whole.more) text(frame, code.x + code.columns - 1, y, MORE_RIGHT, tone(base), clip);
}

/**
 * The code an outdated box was written on, quoted back under its lines: the numbers of the side the box
 * was written for, the other side's column blank, in the pane's muted ink. It scrolls and wraps with the
 * patch's own code, so a long line never runs off its section.
 */
function drawQuote(frame: Frame, inner: Rect, row: Row, view: DiffView, y: number, codeDraw: CodeDraw): void {
  const { wrap, numberColumns, muted, tone } = codeDraw;
  const code = quotedCode(inner, numberColumns);
  const figures = `${String(row.old ?? "").padStart(numberColumns)} ${String(row.new ?? "").padStart(numberColumns)} `;
  text(frame, inner.x, y, figures, tone(muted), inner);
  if (!wrap) {
    drawCut(frame, code, row, null, view.left, y, muted, tone, muted, inner);
    return;
  }
  wrappedRows(row, code.columns).forEach((stretch, at) => {
    if (at > 0) text(frame, code.x - 1, y + at, CONTINUED, tone(muted), inner);
    drawInked(frame, code.x, y + at, stretch, null, tone, muted, muted, inner);
  });
}

/** The per-draw layout and per-row style a code line draws with: the code columns, the wrap and the
 * number gutter of this draw, its muted ink and bottom bound, and the tone and mark ink of the row it is on. */
interface CodeDraw {
  codes: readonly Code[];
  wrap: boolean;
  numberColumns: number;
  muted: StyleInput;
  bottom: number;
  tone: (input: StyleInput) => number;
  markInk: Color;
}

/**
 * One code line: Stacked's single column, or Split's pair side by side, each with its own numbers.
 * The line is cut at the pane's edge and scrolled, or wrapped under its code column with the gutter
 * blank and the sketch's arrow where the marker was. `ink` is the file's tokens, once they are
 * there: null draws the line in its side's own colour, as the Diff drew before them. A row a box of
 * `noted` covers carries its mark in the gutter, between the numbers and the sign.
 */
function drawCode(frame: Frame, inner: Rect, line: PatchLine, view: DiffView, ink: Ink | null, noted: readonly Box[], y: number, codeDraw: CodeDraw): void {
  const { codes, wrap, numberColumns, muted, bottom, tone, markInk } = codeDraw;
  const halves = line.kind === "pair" ? split(inner, "columns", [-50, -50], 1) : [inner];
  const sides = line.kind === "row" ? [line.row] : line.kind === "pair" ? [line.left, line.right] : [];
  // Each side wraps on its own width, so the line is as tall as its tallest side.
  const pieces = sides.map((row, slot) => (row ? (wrap ? wrappedRows(row, codes[slot]?.columns ?? 0) : [{ text: row.text, at: 0 }]) : []));
  const tall = Math.max(1, ...pieces.map((stretches) => stretches.length));

  for (let k = 0; k < tall; k++) {
    const at = y + k;
    if (at >= bottom) return;
    if (at < inner.y) continue;
    // Split's divider runs the pair's whole height, a blank side and all.
    if (line.kind === "pair") text(frame, halves[0]!.x + halves[0]!.columns, at, DIVIDER, tone(muted), { ...inner, y: at, rows: 1 });
    sides.forEach((row, slot) => {
      if (!row) return;
      const stretch = pieces[slot]?.[k];
      // A side that ended before this row has nothing to continue: only its own stretch draws the
      // arrow, and the rows under a shorter side keep the divider alone.
      if (stretch === undefined) return;
      const code = codes[slot]!;
      const clip = halves[slot]!;
      // The row's own fg and bg: a token replaces the colour, never the band under it.
      const base = rowInk(row);
      const numbers = numberInk(row);
      // The band runs under the whole row, gutter to the pane's edge, and the numbers sit on a
      // stronger tint of it; the focused line's band still wins over both, under its tokens. The
      // gutter's tint stops at the pane too: under the numbers' own columns, it would paint over the
      // edge the pane draws around them in a pane narrower than the gutter.
      const gutter = line.kind === "pair" ? numberColumns : 2 * numberColumns + 1;
      if (base.bg) paint(frame, { x: clip.x, y: at, columns: clip.columns, rows: 1 }, tone({ bg: base.bg }));
      if (numbers) paint(frame, { x: clip.x, y: at, columns: Math.min(gutter, clip.columns), rows: 1 }, tone({ bg: numbers }));
      if (k > 0) {
        text(frame, code.x - 1, at, CONTINUED, tone({ ...muted, bg: base.bg }), clip);
      } else {
        // Stacked prints both of a line's numbers; a Split cell prints only its own side's.
        const figures =
          line.kind === "pair"
            ? String((slot === 0 ? row.old : row.new) ?? "").padStart(numberColumns)
            : `${String(row.old ?? "").padStart(numberColumns)} ${String(row.new ?? "").padStart(numberColumns)} `;
        text(frame, clip.x, at, figures, tone({ ...muted, bg: numbers }), clip);
        // The `+`/`-` sign sits on the band in the pane's own ink, as GitHub draws it: the side's
        // colour is the band behind the line, not the character in front of it.
        text(frame, code.x - 1, at, MARK[row.kind], tone({ bg: base.bg }), clip);
      }
      const tokens = tokensOf(ink, line, row, slot);
      // The box mark sits on the gutter column between the numbers and the row's own sign: a Split cell
      // marks the side it shows, and Stacked marks whichever of the row's two sides a box covers.
      const marked =
        line.kind === "pair"
          ? covers(noted, slot === 0 ? "old" : "new", slot === 0 ? row.old : row.new)
          : covers(noted, "old", row.old) || covers(noted, "new", row.new);
      if (marked && k === 0) {
        const markX = clip.x + (line.kind === "pair" ? numberColumns : 2 * numberColumns + 1);
        // The mark is the Comments' yellow, on the row's own band: a strip against the red, green or
        // plain band rather than a replacement for it.
        text(frame, markX, at, NOTE_MARK, tone({ fg: markInk, bg: base.bg }), clip);
      }
      if (wrap) drawInked(frame, code.x, at, stretch, tokens, tone, base, muted, clip);
      else drawCut(frame, code, row, tokens, view.left, at, base, tone, muted, clip);
    });
  }
}

/**
 * The tokens of the cell `slot` shows: Split's left cell is the old file and its right the new one,
 * and Stacked's single cell is the side its row belongs to, a context line being the new file's,
 * which is the file the change makes.
 */
function tokensOf(ink: Ink | null, line: PatchLine, row: Row, slot: number): readonly Token[] | null {
  if (ink === null) return null;
  const side = line.kind === "pair" ? (slot === 0 ? ink.old : ink.new) : row.kind === "del" ? ink.old : ink.new;
  return side.get(row) ?? null;
}

/** The Diff's own state that only `diffKey` tends dies with every key the page answers itself,
 * because those keys never reach it: a held `z` is half a fold (`z 1 3 space` folds, it does not
 * finish a `z space`), and `d`'s question has been left behind with the box it was about. */
export const forgetDiff = (view: DiffView | null): void => {
  if (view === null) return;
  view.halfZ = false;
  view.deleting = null;
};

/**
 * One key on the Diff: true when it did something, or what the mount must do for it. Moves keep the
 * cursor in reach; the draw that follows scrolls it into sight, so a key never needs to know the
 * pane's height.
 */
export function diffKey(view: DiffView, key: Key): boolean | PaneIntent {
  followSettings(view);
  const was = patchRows(view);
  const answer = answerKey(view, key);
  // A key that moved the patch's cursor or re-laid its rows takes the view back from the wheel.
  if (patchRows(view) !== was) release(view.diff);
  return answer;
}

function answerKey(view: DiffView, key: Key): boolean | PaneIntent {
  const plain = !key.ctrl && !key.alt;
  // A composer takes every key while it is open, the mouse included: nothing typed into a Note's body
  // moves the Diff under it. Only `ctrl-c` is the app's, and it answers that itself.
  if (view.composer !== null) return composeAnswer(view, composeKey(view.composer, key));
  // `d`'s question holds every key: `y` deletes the row, and anything else leaves it as it stands.
  if (view.deleting !== null) {
    const target = view.deleting;
    view.deleting = null;
    if (plain && key.alone && key.text === "y") return deleteTarget(view, target);
    return true;
  }
  // A selection is the Diff's while it lasts: `esc` cancels it and never goes back, `j` and `k` take it
  // further, and `c` writes what it holds. Every other key leaves it to the rule below, whatever the key
  // is: one rule for the whole keymap, so a key added to the Diff cannot leave a stale range behind.
  const selected = view.selection;
  const laid = selected === null ? null : rowLayout(view);
  if (selected !== null) {
    if (key.name === "escape") {
      view.selection = null;
      return true;
    }
    if (plain && (key.text === "j" || key.text === "k")) return extendSelection(view, key.text === "j" ? 1 : -1);
    if (plain && key.text === "c") return startCompose(view);
  }
  const answer = diffOwnKey(view, key, plain);
  // A key that moved the cursor row, the scroll or the rows themselves ends it: the rows the selection
  // holds are not the rows it held. A key that leaves every one of them where it was leaves it too, which
  // is how `y`/`o` name a line and `h`/`l` look along the same rows without dropping the range. A key that
  // started a selection of its own (`V`) keeps the one it just made.
  if (selected !== null && view.selection === selected && rowLayout(view) !== laid) view.selection = null;
  return answer;
}

/** Applies one key to the Diff, handing what a write said to the page's notice before the Diff
 * forgets it, and returns the page's answer. */
export function diffAnswer(
  view: DiffView,
  input: Key,
  frame: Frame,
  page: {
    clock: Clock;
    notice: (notice: Notice) => void;
    answer: (answer: boolean | PaneIntent, frame: Frame) => boolean | Intent;
  },
): boolean | Intent {
  const answer = diffKey(view, input);
  if (view.notice !== null) {
    page.notice(errorNotice(page.clock, view.notice));
    view.notice = null;
  }
  return page.answer(answer, frame);
}

/**
 * Where the rows a selection holds are, in one string: the row each pane's cursor is on, the anchors a
 * `z` chord asks the scroll for, the folds and the rows the boxes take, the view and the wrap,
 * the tree's folds and whether it shows at all, and where the keys are — the question `d` asked about a row
 * is one of them, since the row it names is about to go. A key that leaves this string as it was moved
 * none of them: `y`/`o` name a line and `h`/`l`/`0` step sideways over the same rows, so none of the four
 * ends a selection. The sideways column is left out on purpose, and so is the selection's own end, which
 * is what `j` and `k` move.
 */
const rowLayout = (view: DiffView): string =>
  JSON.stringify([patchRows(view), view.diff.anchor, view.tree.cursor, view.tree.anchor, view.focus, view.deleting, view.treeShown, [...view.closed].sort()]);

/** The part of `rowLayout` the patch's own lines answer for: its cursor and the rows it lays. */
const patchRows = (view: DiffView): string =>
  JSON.stringify([view.diff.cursor, view.wrap, view.split, [...view.folded].sort(), view.boxes.map(boxRows)]);

/**
 * The rows one box takes of the diff, and where it stands: a read of the Comments that moves either
 * re-lays every row below it, so the boxes are part of what a selection holds. A folded box is one row
 * however many entries it has.
 */
const boxRows = (box: Box): string =>
  JSON.stringify([
    box.comment.id,
    box.comment.path,
    box.comment.side,
    box.comment.firstLine,
    box.comment.lastLine,
    box.comment.outdated,
    box.comment.lines.length,
    box.folded,
    box.folded ? 0 : box.entries.length,
  ]);

/**
 * Puts a fresh read of the PR's Comments under the Diff's lines. The boxes are rows of the diff, so a
 * read that moves them — a reply that grew one, a Note another process resolved, one that landed or
 * went — ends the selection the way a key that moves a row does. A read that leaves every row where it
 * stood keeps it, which is what a poll that found the same Comments is.
 */
export function placeBoxes(view: DiffView, boxes: Box[]): void {
  const laid = rowLayout(view);
  view.boxes = boxes;
  if (view.selection !== null && rowLayout(view) !== laid) view.selection = null;
}

/** The keys the Diff answers once a selection is out of the way: its `V` and `c`, its view choices, the
 * chord and the jumps, the boxes', and the pane that has the keys. */
function diffOwnKey(view: DiffView, key: Key, plain: boolean): boolean | PaneIntent {
  // A held `z`, whose second may be `z`, `space` or `enter`: those three are the chord's here, never
  // the pane's, so `z space` does not fold and `z enter` does not open.
  if (view.halfZ) {
    view.halfZ = false;
    const anchor = plain ? (key.name === "enter" ? "top" : Z_CHORD[key.text]) : undefined;
    if (anchor !== undefined) return anchorKey(view, anchor);
  }
  // `V` selects the cursor's code row and `c` writes a Note there: the patch's own keys, since both act
  // on the lines it shows.
  if (plain && key.text === "V") return startSelection(view);
  if (plain && key.text === "c") return startCompose(view);

  // `F` and `tab` are the page's, which owns which left pane shows and where the keys are; the
  // Diff only draws the panes it is handed.
  // `s` is a view choice, not a pane's: the last draw said which view is up, so the key flips it,
  // and from now on the owner's choice wins at any width.
  if (plain && key.text === "s") {
    remember(view, DIFF_VIEW_SETTING, view.showsSplit ? "stacked" : "split");
    return true;
  }
  // `w` is a choice like `s`: the lines wrap under their code column from now on, which is every
  // column they have, so the sideways scroll it hides goes back to the first.
  if (plain && key.text === "w") {
    remember(view, DIFF_WRAP_SETTING, view.wrap ? "off" : "on");
    view.left = 0;
    return true;
  }
  // `o`/`y` name the line the diff's cursor is on, from either pane: the tree's `]`/`[` move that
  // cursor too, so the file it holds is the one the owner is looking at.
  if (plain && key.alone && (key.text === "o" || key.text === "y")) {
    const url = linkAt(view);
    if (!url) return false;
    return { kind: key.text === "o" ? "open" : "copied", url };
  }
  // `]`/`[` and `}`/`{` name a place in the diff, not a pane: they move its cursor from either.
  if (jumpKey(view, key, plain)) return true;
  // `n`/`N` walk the pull request's Comments the same way, inline boxes and Outdated ones alike.
  if (boxKey(view, key, plain)) return true;
  // `r`, `e`, `d` and `x` act on the box the cursor stands on, and off a box they are the patch's own:
  // `d` pages down as it always has.
  if (boxActionKey(view, key, plain)) return true;
  // `z` waits for the second key of a chord, as the page's `g` waits for its second.
  if (plain && key.text === "z") {
    view.halfZ = true;
    return true;
  }

  return view.focus === "tree" ? treeKey(view, key) : patchKey(view, key, plain);
}

/** The two keys that complete a held `z` and type a character, and where each puts the cursor's row;
 * `enter`, the third, has no character of its own. */
const Z_CHORD: Readonly<Record<string, Anchor>> = { z: "centre", " ": "bottom" };

/** The scroll of the pane with the keys, for a key that moves its cursor: a patch the wheel moved
 * follows its cursor again. */
function followAgain(view: DiffView): Scroll {
  if (view.focus === "tree") return view.tree;
  release(view.diff);
  return view.diff;
}

/**
 * Puts the cursor's row where `anchor` asks on the pane the keys are in: the next draw moves the
 * scroll for it, with the heights only it knows.
 */
function anchorKey(view: DiffView, anchor: Anchor): boolean {
  followAgain(view).anchor = anchor;
  return true;
}

/** `]`/`[` on the next or previous file, `}`/`{` on the next or previous hunk, whatever the focus.
 * From the tree the cursor there follows the file, so both panes say where the keys are. */
function jumpKey(view: DiffView, key: Key, plain: boolean): boolean {
  if (!plain) return false;
  const file = key.text === "]" || key.text === "[";
  if (!file && key.text !== "}" && key.text !== "{") return false;
  release(view.diff);
  const lines = diffLines(view);
  const step: 1 | -1 = key.text === "]" || key.text === "}" ? 1 : -1;
  const to = seek(lines, view.diff.cursor, step, step > 0 ? lines.length - 1 : 0, file ? isFile : isHunk);
  if (to === null) return false;
  view.diff.cursor = to;
  // The tree's cursor goes with the patch's, whichever pane the keys are in.
  followPatch(view);
  return true;
}

/**
 * `n`/`N` on the next or previous box of the pull request's Comments, inline or outdated, whatever the
 * focus. A folded file draws none of its boxes, so the file that holds the next one is unfolded to
 * reach it: a walk from the top of a long Diff opens the files it walks into.
 */
function boxKey(view: DiffView, key: Key, plain: boolean): boolean {
  if (!plain || (key.text !== "n" && key.text !== "N")) return false;
  release(view.diff);
  const step: 1 | -1 = key.text === "n" ? 1 : -1;
  let lines = diffLines(view);
  // The box the cursor stands in, whose other stops are not somewhere else to go.
  const here = lines[view.diff.cursor];
  const standing = here?.kind === "box" ? here.box : null;
  const next = (list: Line): boolean => list.kind === "box" && list.box !== standing;
  // The box at either end of the list is where the walk stops, so `n` past the last and `N` before the
  // first answer nothing.
  const nearest = (list: Line[]): number | null =>
    seek(list, view.diff.cursor, step, step > 0 ? list.length - 1 : 0, next);
  let at = nearest(lines);
  if (at === null) {
    const folded = foldedFile(lines, view, step);
    if (folded === null) return false;
    view.folded.delete(folded);
    // The rows the fold gives back sit above the cursor, which keeps its own line by moving down as
    // many as appeared.
    const before = lines.length;
    lines = diffLines(view);
    if (step < 0) view.diff.cursor += lines.length - before;
    at = nearest(lines);
  }
  if (at === null) return false;
  view.diff.cursor = at;
  // The tree's cursor goes with the patch's, whichever pane the keys are in.
  followPatch(view);
  return true;
}

/** The nearest folded file on `step`'s side that holds a box: the first whose header is the cursor's own
 * line or below it, or the last above it. Null when no folded file holds one that way. */
function foldedFile(lines: readonly Line[], view: DiffView, step: 1 | -1): string | null {
  let pick: { at: number; path: string } | null = null;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.kind !== "file") continue;
    const path = line.entry.file.path;
    if (!view.folded.has(path) || !view.boxes.some((box) => box.comment.path === path)) continue;
    if (step > 0 ? at < view.diff.cursor : at >= view.diff.cursor) continue;
    if (pick === null || (step > 0 ? at < pick.at : at > pick.at)) pick = { at, path };
  }
  return pick === null ? null : pick.path;
}

/** Puts the tree's cursor where the patch's is: on the row of the file the patch's cursor is in, or
 * on the nearest folder row still drawn above it when that file's folder is closed. */
function followPatch(view: DiffView, rows = treeRows(view)): void {
  const entry = fileAt(diffLines(view), view.diff.cursor);
  if (!entry) return;
  const at = markOf(rows, entry.file.path);
  if (at === null || at === view.tree.cursor) return;
  view.tree.cursor = at;
}

/**
 * The vertical motions, the same in both panes: `j`/`k`, `d`/`u` and their `ctrl` forms, a page of
 * half, and `G` for the last. True when the key moved the cursor, which the draw then shows.
 */
function moveKey(scroll: Scroll, key: Key, last: number): boolean {
  const to = movedTo(scroll.cursor, scroll.page, key, last);
  if (to === null) return false;
  // `movedTo` clamps what it moves; only `"last"` is left to clamp, and to the floor an empty list
  // needs, since its last row is -1.
  scroll.cursor = to === "last" ? Math.max(0, last) : to;
  return true;
}

/** `gg`: the cursor to the top of the pane the keys are on: the line above the patch's first, or the
 * tree's first row. The page feeds the chord and calls this, so the Diff owns one key of it here. */
export function diffTop(view: DiffView): true {
  followSettings(view);
  const scroll = followAgain(view);
  scroll.cursor = 0;
  // The selection names the rows it was started on, and this is another one; so is a question about a
  // box the cursor has just left.
  view.selection = null;
  view.deleting = null;
  return true;
}

/** What a key the composer answered leaves the Diff: a save writes the body, a discard closes the box,
 * and the app answers the two keys that are its own. */
function composeAnswer(view: DiffView, answer: ComposeAnswer): boolean {
  if (answer === false) return false;
  if (answer === "discard") view.composer = null;
  // A composer only ever opens where the page gave the Diff its writes, so a save has them to hand.
  else if (answer === "save" && view.composer !== null && view.notes !== null) saveNote(view, view.composer, view.notes);
  return true;
}

/**
 * Saves the body the composer holds, through the write the box was opened for. The store refuses a body
 * that says nothing, and the box stays open on that refusal so what the owner typed is not lost to it;
 * any other refusal closes the box, since nothing the owner types next would be written either.
 */
function saveNote(view: DiffView, composer: Composer, notes: NoteActions): void {
  // The repository can leave the Allowlist while the box is open — another shell's untrack — and then
  // there is no row of it left to write, a reply or an edit as much as a Note. The store's answer for
  // one is a Note the store has not got, which says nothing of the reason.
  if (!notes.tracked()) {
    view.composer = null;
    view.selection = null;
    view.notice = NOT_TRACKED(view.repo);
    return;
  }
  const answer = written(notes, composer);
  if (answer.outcome === "empty-body") {
    composer.error = NEEDS_BODY;
    return;
  }
  view.composer = null;
  view.selection = null;
  view.notice = refusal(view, answer.outcome);
  if (answer.outcome === "written") view.revealNote = noteId(answer.note.id);
}

/** The one write a composer's save asks for, as the Notes module answers it. */
function written(notes: NoteActions, composer: Composer): NoteWrite {
  const { save, body } = composer;
  if (save.kind === "note") return notes.write(save.draft, body);
  if (save.kind === "reply") return notes.reply(save.note, body);
  if (save.kind === "editNote") return notes.editNote(save.note, body);
  return notes.editReply(save.reply, body);
}

/** The diff lines that draw the patch's own rows: a Stacked row, or a Split pair, which a Note can be
 * written on. A file's header sits in `PatchLine` but has no line of its own to write on. */
type CodeLine = Extract<Line, { kind: "row" } | { kind: "pair" }>;

/** Whether a diff line is a code row a Note can sit on: one of Stacked's patch rows, or one of Split's
 * pairs. A file's header, a hunk's, a patch note's, a box and a quote are none of them. */
const isCode = (line: Line): line is CodeLine =>
  line.kind === "pair" || (line.kind === "row" && (line.row.kind === "add" || line.row.kind === "del" || line.row.kind === "ctx"));

/** Whether a code row is a deletion on its own: Stacked's removed row, or Split's pair with no right
 * cell. A pair the new side shows counts as the new side. */
const isDeletion = (line: CodeLine): boolean => (line.kind === "pair" ? line.right === null : line.row.kind === "del");

/** The number a code row carries on `side`, or null when that side has none there. */
const numberOn = (line: CodeLine, side: NoteSide): number | null =>
  line.kind === "pair" ? (side === "old" ? (line.left?.old ?? null) : (line.right?.new ?? null)) : side === "old" ? line.row.old : line.row.new;

/** The words of a code row, the new side's where a pair shows both. */
const codeText = (line: CodeLine): string => (line.kind === "pair" ? (line.right ?? line.left)!.text : line.row.text);

/**
 * Where the line `at` of `before` is in `after`: in the same file, the nearest code row with the same
 * words, else the nearest by number. `same` says the words matched. Null when the file is gone.
 */
function heirOf(before: readonly Line[], after: readonly Line[], at: number): { at: number; same: boolean } | null {
  const path = before.length === 0 ? undefined : entryAt(before, at)?.file.path;
  const header = after.findIndex((line) => line.kind === "file" && line.entry.file.path === path);
  if (path === undefined || header < 0) return null;
  // A hunk's header, a box or a quote is found by the code row or the file's header it follows.
  let from = at;
  while (from > 0 && before[from]!.kind !== "file" && !isCode(before[from]!)) from--;
  const was = before[from]!;
  let found = header;
  let same = was.kind === "file";
  if (isCode(was)) {
    const side: NoteSide = isDeletion(was) ? "old" : "new";
    const number = numberOn(was, side) ?? 0;
    let nearest = Infinity;
    for (let i = header + 1; i < after.length && after[i]!.kind !== "file"; i++) {
      const line = after[i]!;
      const now = isCode(line) ? numberOn(line, side) : null;
      if (!isCode(line) || now === null) continue;
      const matches = codeText(line) === codeText(was);
      const distance = Math.abs(now - number);
      if (matches === same ? distance >= nearest : same) continue;
      found = i;
      same = matches;
      nearest = distance;
    }
  }
  const below = found + at - from;
  return { at: after[below]?.kind === before[at]!.kind ? below : found, same };
}

/**
 * Gives `view`, a fresh read of the scope `last` showed, what the owner had there: the keys' place in
 * both panes, the folds, and a Note being written. Files change on disk while the owner reads, so a
 * read that took these away would do it at every save.
 */
export function keepPlace(view: DiffView, last: DiffView): void {
  view.focus = view.treeShown ? last.focus : "diff";
  view.left = last.left;
  view.roomy = last.roomy;
  view.area = last.area;
  view.halfZ = last.halfZ;
  view.composer = last.composer;
  view.deleting = last.deleting;
  view.notice = last.notice;
  view.revealNote = last.revealNote;
  view.closed = new Set(last.closed);
  for (const { file } of last.files) {
    if (last.folded.has(file.path)) view.folded.add(file.path);
    else view.folded.delete(file.path);
  }
  const folds = new Map(last.boxes.map((box) => [box.comment.note, box]));
  for (const box of view.boxes) {
    const was = box.comment.note === null ? undefined : folds.get(box.comment.note);
    if (was !== undefined && was.comment.resolved === box.comment.resolved) box.folded = was.folded;
  }

  const wasRow = treeRows(last)[last.tree.cursor];
  const row = wasRow === undefined ? -1 : treeRows(view).findIndex((each) => each.node.path === wasRow.node.path);
  view.tree = { ...last.tree, cursor: row < 0 ? last.tree.cursor : row };
  view.followed = last.followed;
  view.tree.top = Math.max(0, last.tree.top + view.tree.cursor - last.tree.cursor);

  const before = diffLines(last);
  const after = diffLines(view);
  const cursor = clamp(last.diff.cursor, before.length - 1);
  const heir = heirOf(before, after, cursor)?.at ?? cursor;
  view.diff = { ...last.diff, cursor: heir, top: Math.max(0, last.diff.top + heir - cursor) };

  const picked = last.selection;
  if (picked === null) return;
  const anchor = heirOf(before, after, picked.anchor);
  const at = heirOf(before, after, picked.at);
  // A selection whose rows changed is no longer the one the owner picked.
  if (!anchor?.same || !at?.same || at.at - anchor.at !== picked.at - picked.anchor) return;
  view.selection = { ...picked, anchor: anchor.at, at: at.at };
}

/** Starts a selection at the cursor's code row, if it is on one and the keys are in the patch. */
function startSelection(view: DiffView): boolean {
  if (view.focus !== "diff" || view.notes === null) return false;
  const lines = diffLines(view);
  const at = clamp(view.diff.cursor, lines.length - 1);
  if (!isCode(lines[at]!)) return false;
  view.selection = { anchor: at, at, laid: rowChoices(view) };
  return true;
}

/**
 * Takes the free end of the selection one code row `step` away, stopping at the edge of the hunk the
 * selection started in: a Note is written on lines one hunk shows, and the headers between hunks are
 * not lines it can be written on. The key is the Diff's even when there is nothing to move it over.
 */
function extendSelection(view: DiffView, step: 1 | -1): boolean {
  const selection = view.selection!;
  release(view.diff);
  const lines = diffLines(view);
  const [first, last] = hunkBounds(lines, selection.anchor);
  for (let i = selection.at + step; i >= first && i <= last; i += step) {
    if (!isCode(lines[i]!)) continue;
    selection.at = i;
    view.diff.cursor = i;
    return true;
  }
  return true;
}

/**
 * Takes the free end of the selection to the line `under` the pointer, kept inside the hunk it
 * started in and, over a line that holds no code, at the nearest code line towards the start. The
 * cursor goes with it and the view stays where it is.
 */
function selectTo(view: DiffView, under: number): void {
  const selection = view.selection!;
  const lines = diffLines(view);
  const [first, last] = hunkBounds(lines, selection.anchor);
  let at = Math.min(Math.max(under, first), last);
  while (!isCode(lines[at]!)) at += Math.sign(selection.anchor - at);
  view.diff.held = true;
  selection.at = at;
  view.diff.cursor = at;
}

/**
 * The lines of the hunk `at` sits in, both ends included: from the hunk's header, or the file's above
 * it, to the line before the next header either of them draws.
 */
function hunkBounds(lines: readonly Line[], at: number): [number, number] {
  const header = (line: Line): boolean => line.kind === "file" || (line.kind === "row" && line.row.kind === "hunk");
  let first = 0;
  for (let i = at; i >= 0; i--) {
    if (!header(lines[i]!)) continue;
    first = i;
    break;
  }
  let last = lines.length - 1;
  for (let i = at + 1; i < lines.length; i++) {
    if (!header(lines[i]!)) continue;
    last = i - 1;
    break;
  }
  return [first, last];
}

/** The diff lines a Note is written on: every line between the selection's ends, or the cursor's line
 * alone — `startCompose` keeps the patch's own rows of them, and drops the boxes in between. */
const pickedRows = (view: DiffView, lines: readonly Line[]): number[] => {
  const selection = view.selection;
  if (selection === null) return [clamp(view.diff.cursor, lines.length - 1)];
  const rows: number[] = [];
  for (let i = Math.min(selection.anchor, selection.at); i <= Math.max(selection.anchor, selection.at); i++) rows.push(i);
  return rows;
};

/**
 * Opens the composer on the selection's lines, or on the cursor's code row when nothing is selected.
 * It does nothing at all where a Note cannot be written: on a header, a box or a file GitHub sent no
 * patch for, when the Diff holds no head commit, or when the pane has no room for the box.
 */
function startCompose(view: DiffView): boolean {
  const head = view.head;
  if (head === null) return false;
  const lines = diffLines(view);
  const picked = pickedRows(view, lines).filter((at) => isCode(lines[at]!));
  const draft = picked.length === 0 ? null : noteDraft(view, head, lines, picked);
  if (draft === null) return false;
  const { path, firstLine, lastLine } = draft.location;
  return openComposer(view, { lead: "Note on", path, firstLine, lastLine }, { kind: "note", draft });
}

/**
 * Where a Note on the rows `picked` sits: its file, the side those rows are read on — `old` only when
 * every one of them is a deletion, `new` otherwise — the first and last line number the rows carry on
 * that side, and the text of those lines as the store will keep it to place the Note by later.
 */
function noteDraft(view: DiffView, head: string, lines: readonly Line[], picked: readonly number[]): NoteDraft | null {
  const entry = entryAt(lines, picked[0]!);
  if (entry === null) return null;
  const rows = picked.map((at) => lines[at]!).filter(isCode);
  const side: NoteSide = rows.every(isDeletion) ? "old" : "new";
  const numbers = rows.map((line) => numberOn(line, side)).filter((line): line is number => line !== null);
  if (numbers.length === 0) return null;
  const firstLine = Math.min(...numbers);
  const lastLine = Math.max(...numbers);
  const anchor = side === "old" ? view.oldAnchor : head;
  if (anchor === null) return null;
  const files = view.files.map((each) => each.file);
  return {
    anchor,
    location: { path: entry.file.path, side, firstLine, lastLine, lines: linesOn(files, entry.file.path, side, firstLine, lastLine) },
  };
}

/** What the Diff says when a box key would write something Forge View may not write: GitHub Comments are
 * GitHub's, and only what the owner wrote is the owner's to change or delete. */
const GITHUB_READ_ONLY = "GitHub Comments are read-only in Forge View";
const NOT_YOURS = "you can edit and delete only your own Notes and replies";
/** What `d` asks before it deletes: `y` deletes, any other key leaves the row as it stands. */
const DELETE_NOTE = "Delete the Note? y/n";
const DELETE_REPLY = "Delete the reply? y/n";
/** What a write says when the row it names is gone: another process, or the store's own tidy-up, took
 * it while the Diff was drawing it. */
const GONE = "it was already gone";

/** The four box keys, as the row under the cursor answers them. */
type BoxAct = "r" | "e" | "d" | "x";

const isBoxAct = (text: string): text is BoxAct => text === "r" || text === "e" || text === "d" || text === "x";

/**
 * The keys that act on the box under the cursor: `r` answers it, `e` changes a row of it, `d` deletes
 * one after its question, and `x` resolves the Note or opens it again. A GitHub Comment is GitHub's, so
 * all four are refused there with one message, and the store never sees them.
 */
function boxActionKey(view: DiffView, key: Key, plain: boolean): boolean {
  if (!plain || !key.alone || !isBoxAct(key.text)) return false;
  const act = key.text;
  // The keys act on the row the patch's cursor is on, which is only where they are while the patch has
  // the keys: the tree's cursor is a file, not a box.
  if (view.focus !== "diff") return false;
  const lines = diffLines(view);
  const line = lines[clamp(view.diff.cursor, lines.length - 1)];
  if (line?.kind !== "box") return false;
  return boxAction(view, act, line.box, line.at);
}

/** One box key on the entry `at` of `box`: the Note itself at 0, a reply under it after that. */
function boxAction(view: DiffView, act: BoxAct, box: Box, at: number): boolean {
  const { kind, note, resolved } = box.comment;
  if (kind === "github") {
    view.notice = GITHUB_READ_ONLY;
    return true;
  }
  const notes = view.notes;
  if (notes === null || note === null) return false;
  if (act === "r") return replyTo(view, box, note);
  if (act === "x") return setResolved(view, resolved ? notes.reopen(note) : notes.resolve(note));
  // `e` and `d` act on one row: the Note's own body, or one reply under it.
  const entry = box.entries[at]!;
  if (!ownerWrote(entry.author)) {
    view.notice = NOT_YOURS;
    return true;
  }
  if (act === "e") return editEntry(view, box, note, at);
  // A GitHub Comment's reply carries no id, and by here the box is a Note's.
  const reply = at === 0 ? null : entry.id;
  view.deleting = { note, reply };
  view.notice = reply === null ? DELETE_NOTE : DELETE_REPLY;
  return true;
}

/** Opens the composer on a reply to `note`, about the lines `box` sits on. */
const replyTo = (view: DiffView, box: Box, note: number): boolean => {
  const { path, firstLine, lastLine } = box.comment;
  return openComposer(view, { lead: "Reply on", path, firstLine, lastLine }, { kind: "reply", note });
};

/** Opens the composer on the body of the entry `at`, so the owner can change what it says. */
function editEntry(view: DiffView, box: Box, note: number, at: number): boolean {
  const entry = box.entries[at]!;
  const { path, firstLine, lastLine } = box.comment;
  if (at === 0) return openComposer(view, { lead: "Edit Note on", path, firstLine, lastLine }, { kind: "editNote", note }, entry.body);
  if (entry.id === null) return false;
  return openComposer(view, { lead: "Edit reply on", path, firstLine, lastLine }, { kind: "editReply", reply: entry.id }, entry.body);
}

/** Deletes the row `d` asked about: the Note and the replies under it, or one reply alone. */
function deleteTarget(view: DiffView, target: DeleteTarget): boolean {
  const notes = view.notes!;
  const answer = target.reply === null ? notes.deleteNote(target.note) : notes.deleteReply(target.reply);
  view.notice = refusal(view, answer.outcome);
  return true;
}

/** Takes a resolve or a reopen, and puts the cursor back on the box it changed: a resolved box folds and
 * a reopened one unfolds, so the lines under the cursor are not the lines it had. */
function setResolved(view: DiffView, answer: NoteAnswer): boolean {
  view.notice = refusal(view, answer.outcome);
  if (answer.outcome === "written") view.revealNote = noteId(answer.note.id);
  return true;
}

/** What a write says when the repository left the Allowlist: nothing it holds would be kept. */
const NOT_TRACKED = (repo: string | null): string => `Note not saved: ${repo ?? "the repository"} is not tracked`;

/** What a write that did not go through says on the page's short-message line: null when it did, and
 * null for a body the composer has refused already, which is the composer's to say. */
function refusal(view: DiffView, outcome: NoteWrite["outcome"]): string | null {
  if (outcome === "untracked") return NOT_TRACKED(view.repo);
  if (outcome === "not-yours") return NOT_YOURS;
  if (outcome === "unknown") return GONE;
  return null;
}

/**
 * Puts a composer over the Diff, if it has room for one and the page has given the Diff what a save
 * writes through: a pane too small for the box opens nothing, as a box with no room draws nothing.
 */
function openComposer(view: DiffView, title: ComposeTitle, save: ComposeSave, body = ""): boolean {
  const area = view.area;
  if (area === null || view.notes === null || composerBox(area) === null) return false;
  view.composer = startComposer(title, save, body);
  return true;
}

/** A key on the tree: a file's `space` folds its patch, and `enter` or `l` takes the keys to it. */
function treeKey(view: DiffView, key: Key): boolean {
  return keyTree(treeRows(view), view.tree, view.closed, key, {
    fold: (node) => flip(view.folded, node.path),
    open: (node) => {
      const entry = node.entry;
      view.folded.delete(node.path);
      view.focus = "diff";
      const header = diffLines(view).findIndex((line) => line.kind === "file" && line.entry === entry);
      view.diff.cursor = Math.max(0, header);
      view.diff.top = view.diff.cursor;
      release(view.diff);
    },
  });
}

function patchKey(view: DiffView, key: Key, plain: boolean): boolean {
  const lines = diffLines(view);
  const last = lines.length - 1;
  if (moveKey(view.diff, key, last)) {
    release(view.diff);
    return true;
  }

  // `0` is the first column; `h`/`l` step the code sideways, leaving the gutter where it is. A
  // wrapped line shows every column it has, so there is nothing to step.
  if (plain && key.text === "0") {
    view.left = 0;
    return true;
  }
  if (plain && (key.text === "h" || key.text === "l")) {
    if (view.wrap) return false;
    view.left = key.text === "l" ? view.left + SCROLL_STEP : Math.max(0, view.left - SCROLL_STEP);
    return true;
  }

  if (plain && key.text === " ") {
    // A box folds where it stands, and the cursor stays on it however many stops it just gave back.
    const line = lines[clamp(view.diff.cursor, last)];
    if (line?.kind === "box") {
      const box = line.box;
      box.folded = !box.folded;
      view.diff.cursor = Math.max(0, diffLines(view).findIndex((each) => each.kind === "box" && each.box === box));
      return true;
    }
    // The file the cursor's line belongs to, folded or unfolded where it stands.
    const entry = fileAt(lines, view.diff.cursor);
    if (!entry) return false;
    // Folding hides the lines under the cursor, which goes back up to the header it folded.
    if (flip(view.folded, entry.file.path)) {
      view.diff.cursor = clamp(lines.findIndex((line) => line.kind === "file" && line.entry === entry), last);
    }
    return true;
  }
  return false;
}

const isFile = (line: Line): boolean => line.kind === "file";

const isHunk = (line: Line): boolean => line.kind === "row" && line.row.kind === "hunk";

/** The file a diff line belongs to: its own header, or the patch under one. */
function fileAt(lines: Line[], at: number): DiffFile | null {
  for (let i = Math.min(at, lines.length - 1); i >= 0; i--) {
    const line = lines[i];
    if (line?.kind === "file") return line.entry;
  }
  return null;
}

/** The first line from `at` on that `found` names, a `step` at a time until `end`; null when the
 * list has none that way. */
function seek(lines: Line[], at: number, step: 1 | -1, end: number, found: (line: Line) => boolean): number | null {
  for (let i = at + step; step > 0 ? i <= end : i >= end; i += step) if (found(lines[i]!)) return i;
  return null;
}

/**
 * A path or a ref as a URL takes it: every `/`-separated segment encoded, so a `#`, a `?` or a space
 * in it cannot end the URL where it sits, and the separators left as they are.
 */
export const encodeSegments = (path: string): string => path.split("/").map((segment) => encodeURIComponent(segment)).join("/");

/**
 * The cursor's line on GitHub: the file at the PR's head commit, on the number of the side the cursor
 * has on screen — the new one where the line has it, the old one where it does not. A file's header
 * names the file itself; a hunk, a note, a box or a PR without a repository and a commit name nothing.
 */
function linkAt(view: DiffView): string | null {
  const lines = diffLines(view);
  const at = clamp(view.diff.cursor, lines.length - 1);
  const line = lines[at];
  if (line?.kind === "commit") return view.commitSection?.info.url ?? null;
  if (!view.repo || !view.commit) return null;
  const entry = line?.kind === "file" ? line.entry : fileAt(lines, at);
  if (!line || !entry) return null;
  const base = `https://github.com/${view.repo}/blob/${encodeSegments(view.commit)}/${encodeSegments(entry.file.path)}`;
  if (line.kind === "file") return base;
  if (line.kind === "box" || line.kind === "quote") return null;
  const number = line.kind === "row" ? (line.row.new ?? line.row.old) : (line.right?.new ?? line.left?.old ?? null);
  return number === null ? null : `${base}#L${number}`;
}

/** What the footer says the Diff's keys do, in the order they matter: the app fits them to the
 * footer and adds the ones every screen answers, so the last entries are the first to give way. */
export const DIFF_HINTS =
  "j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes";

/** Every key the Diff answers, for `?`, in the sections the keymap names: the keys that work
 * wherever the Diff has the focus, and the ones each pane answers on its own. The keys every screen
 * answers are the page's, in its `Everywhere` section. */
export const DIFF_SECTIONS: readonly HelpSection[] = [
  {
    name: "Diff",
    entries: [
      ["a", "show all of the pull request's changes"],
      ["] / [", "next / previous file"],
      ["} / {", "next / previous hunk"],
      ["n / N", "next / previous Note or GitHub Comment, inline or outdated, opening the file that holds it"],
      ["zz / z space / z enter", "scroll so the cursor's row is centred, at the bottom, or at the top of the pane"],
      ["space", "fold/unfold: a folder or a file in the tree, the file under the patch's cursor, or a Note's box"],
      ["s", "Split / Stacked (remembered)"],
      ["w", "wrap on/off (remembered)"],
      ["V", "select the cursor's line, to write a Note on more than one"],
      ["c", "write a Note on the selection, or on the cursor's line"],
      ["o / y", "open / copy the file at the cursor's line on GitHub"],
    ],
  },
  {
    name: "Diff, tree focused",
    entries: [
      ["l", "folder: unfold it; file: jump to its patch, focus the diff"],
      ["enter", "file: jump to its patch"],
      ["h", "open folder: close it; a closed one or a file: go to the folder that holds it"],
    ],
  },
  {
    name: "Diff, diff focused",
    entries: [
      ["h l", "scroll sideways (nothing to scroll when wrapping)"],
      ["0", "back to the first column"],
    ],
  },
  {
    name: "Diff, on a box",
    entries: [
      ["r", "reply to the Note the cursor is on"],
      ["e", "edit the Note, or the reply, under the cursor — your own only"],
      ["d", "delete the Note, or the reply, under the cursor — your own only, after its question"],
      ["x", "resolve the Note, or open it again when it is resolved"],
    ],
  },
];

/** `DIFF_SECTIONS` on the pages that take the mouse, which can do what `V` does. */
export const MOUSE_DIFF_SECTIONS: readonly HelpSection[] = DIFF_SECTIONS.map((section) => ({
  ...section,
  entries: section.entries.flatMap((entry): HelpEntry[] => (entry[0] === "V" ? [entry, ["drag", "select lines with the mouse, as `V` does"]] : [entry])),
}));
