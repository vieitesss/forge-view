// The Item page in the terminal: a header with the state, the flags and the Links, the tabs over
// one body, and the Links list drawn over them. src/web/item.ts is where the wording and the data
// come from; this module draws what a terminal can hold, and owns what the keys do to what is
// drawn. The chrome, the paging, the Markdown layout and the Link rows are every screen's, and live
// in the modules that own them.

import { clusterAt, clusterEnd, clusterWidth, drawLines, text, truncate, widthOf, wrap, type Frame, type Key, type Line, type Rect, type StyleInput } from "tui";

import {
  behindBase,
  type BranchUpdateResult,
  type Comment,
  type Commit,
  type Item,
  type ItemDetail,
  type LinkKind,
  type ListedPR,
  type MergeState,
  type Review,
  type ReviewThread,
} from "../github/index.ts";
import { linkRows, type LinkRow } from "../github/links.ts";
import { ago } from "../home.ts";
import type { Poller } from "../poller/index.ts";
import { cornerText, drawRule, drawScrollMark, overlay } from "./chrome.ts";
import {
  DIFF_HINTS,
  DIFF_SECTIONS,
  DIFF_TREE_SETTING,
  DIFF_TREE_WIDTH_SETTING,
  DIFF_VIEW_SETTING,
  DIFF_WRAP_SETTING,
  createDiffView,
  diffKey,
  drawDiff,
  revealLine,
  type DiffIntent,
  type DiffRemembered,
  type DiffView,
} from "./diff-view.ts";
import { FOLD, NF, flagSlots, flagWords, itemMark, reviewStateMark, type Mark, type Tone } from "./icons.ts";
import { FLAGS_COLUMNS, clampListTop } from "./item-list.ts";
import { markdownLines, type Lay } from "./markdown.ts";
import { pageOf } from "./page.ts";
import { palette, type Palette } from "./palette.ts";
import type { HelpEntry, HelpSection, Intent, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

/** The footer while the Links list is over the page and while `U`'s question waits: each holds the
 * page, so each says the whole footer and the app adds nothing to it. */
const LINKS_KEYS = "Links: j k move · enter open · esc L close";
const CONFIRM_LINE = "Update branch? y/n";

/** What the footer says to a `U` that arrived while the branch write it asked for still runs. */
const UPDATING_LINE = "Update already running";

/** What the footer says to a `U` on an Item GitHub would not write a branch for: the key is never
 * silent, and each reason is the one that holds for it. */
const noBranchWrite = (item: Pick<Item, "kind" | "state">, merge: MergeState | null): string => {
  if (item.kind !== "pr") return "only a pull request has a branch";
  if (item.state === "MERGED") return "pull request is merged";
  if (item.state === "CLOSED") return "pull request is closed";
  // A detail cached before the merge state was fetched has none: nothing says where it stands.
  if (merge === null) return "merge state not loaded yet";
  if (merge.mergeable === "CONFLICTING") return "the branch conflicts with its base";
  if (!merge.viewerCanUpdateBranch) return "you cannot update this branch";
  return "branch is up to date with its base";
};

/** The footer of an Item GitHub says is not there: the body says what is missing, and only the keys
 * that still act on it are offered. An Item page always sits over Home, so its way out is `q back`. */
const MISSING_KEYS = "R reload · ? help · q back";

/** What the page says when the repository is outside the Allowlist, and when the Item is not there. */
export const NOT_TRACKED = "not tracked";
const NOT_FOUND = "not found";

/** What a region says while the Item's own read, which only it needs, is in flight. */
const LOADING = "loading…";

/** The keys the page keeps on every tab: the tabs themselves, the Links list, the branch write and
 * the Agent Panel's reserved key. The Diff and the History list these under the rest. */
const TAB_KEYS: readonly HelpEntry[] = [
  ["1 2 3", "Overview / History / Diff"],
  ["go gh gd", "the same tabs"],
  ["L", "the Links list"],
  ["U", "update the branch when it is behind its base"],
  ["a", "the Agent Panel (not yet active)"],
];

/** `tab` on the page's own tabs: it cycles them, and with the two panes drawn it goes between them.
 * The Diff lists the `tab` its tree answers instead. */
const TAB_CYCLES: HelpEntry = ["tab", "cycle tabs; at 150 columns or wider, switch panes"];

/** The keys every tab answers, in the app's words and the tab's: what `j`/`k` and `gg`/`G` move
 * here, and how the owner gets back out — `h` acts inside the History and the Diff. */
const everywhere = (scroll: string, ends: string, back = "q h esc"): readonly HelpEntry[] => [
  ["j k, ↑ ↓", scroll],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["gg / G", ends],
  ["/", "open Search"],
  ["R", "reload this Item from GitHub"],
  ["?", "this help (? or esc closes it)"],
  [back, "back"],
  ["ctrl-c", "quit"],
];

/** The keys, and what each does on the Overview: the ones every tab answers, then the tabs, the split
 * and the keys the body's own links answer. */
const HELP: readonly HelpSection[] = [
  { name: EVERYWHERE, entries: everywhere("scroll the body", "first line / last line") },
  {
    name: "Item page",
    entries: [
      ...TAB_KEYS,
      TAB_CYCLES,
      ["< > =", "narrow, widen or reset the split"],
      ["w", "wrap the code's long lines, or cut them at the pane's edge"],
      ["← →", "step the code sideways, with wrapping off"],
      ["p", "pin or unpin the Issue"],
      ["o", "open on GitHub"],
      ["y", "copy the link"],
    ],
  },
];

/** The Diff's overlay: the keys every tab answers, the page's own, then every key the Diff answers. */
const DIFF_TAB_HELP: readonly HelpSection[] = [
  { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line", "q esc") },
  { name: "Item page", entries: TAB_KEYS },
  ...DIFF_SECTIONS,
];

/** The History's keys, as its footer says them: on its tab the entry list answers more of the
 * page's keys than the page does, as the Diff does. */
const HISTORY_HINTS = "j k move · d u page · gg G ends · enter fold · gd thread in the Diff";

/** The History's overlay: the keys every tab answers, the page's own, then every key the list does. */
const HISTORY_TAB_HELP: readonly HelpSection[] = [
  { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry", "q esc") },
  {
    name: "Item page",
    entries: [...TAB_KEYS, TAB_CYCLES, ["< > =", "narrow, widen or reset the split"], ["p", "pin or unpin the Issue"]],
  },
  {
    name: "History",
    entries: [
      ["enter, h l", "fold or unfold the entry (a commit is one line)"],
      ["gd", "a thread: its line in the Diff"],
      ["o / y", "open / copy the entry on GitHub"],
    ],
  },
];

/** The keys an Item GitHub says is not there answers: what its footer offers, and nothing that needs
 * a body the page does not have. */
const MISSING_HELP: readonly HelpSection[] = [
  {
    name: EVERYWHERE,
    entries: [
      ["R", "reload this Item from GitHub"],
      ["/", "open Search"],
      ["?", "this help (? or esc closes it)"],
      ["q h esc", "back"],
      ["ctrl-c", "quit"],
    ],
  },
];

/** The Diff's keys, as `diffKey` owns them on its tab: one that changes nothing there — `h` while
 * wrapping, `tab` with the tree hidden — still stays out of the app's hands, so `h` never goes back
 * and `tab` never cycles the Item's tabs. */
const DIFF_KEYS: ReadonlySet<string> = new Set([
  "j",
  "k",
  "d",
  "u",
  "G",
  "g",
  "h",
  "l",
  "0",
  " ",
  "]",
  "[",
  "}",
  "{",
  "t",
  "s",
  "w",
  "<",
  ">",
  "=",
  "o",
  "y",
]);

const diffOwns = (key: Key): boolean => {
  if (key.name === "tab" || key.name === "enter" || key.name === "down" || key.name === "up") return true;
  if (key.alt) return false;
  if (key.ctrl) return key.text === "d" || key.text === "u";
  return DIFF_KEYS.has(key.text);
};

type Tab = "overview" | "history" | "diff";

/** The tabs in their order: a PR has all three, an Issue no Diff. */
const TABS: readonly Tab[] = ["overview", "history", "diff"];
const TAB_LABEL: Record<Tab, string> = { overview: "Overview", history: "History", diff: "Diff" };

/** The terminal columns from which the Item page sets the panes side by side, and the Overview's
 * own width there: the History takes what the divider leaves, and wraps its prose in a
 * `PROSE_COLUMNS` measure however much wider than that its pane runs. */
const WIDE_COLUMNS = 150;
const OVERVIEW_COLUMNS = 80;
const PROSE_COLUMNS = 80;

/** Where the owner's split of the two panes is kept: the Overview's columns, as a number.
 * `<` and `>` move it by `SPLIT_STEP`, `=` puts it back to `SPLIT_DEFAULT`, and it never goes below
 * `SPLIT_MIN` or closer to the page's edge than the History's own `SPLIT_GAP`. */
const SPLIT_SETTING = "tui.item.split";
const SPLIT_DEFAULT = OVERVIEW_COLUMNS;
const SPLIT_STEP = 4;
const SPLIT_MIN = 60;
const SPLIT_GAP = 40;

/** Whether the Overview wraps its preformatted lines, kept between runs: `on` or `off`, and anything
 * else — nothing at all on a first run — is on, as the Preview always wraps. */
const OVERVIEW_WRAP_SETTING = "tui.overview.wrap";

/** How far `←`/`→` step the Overview's code sideways with wrapping off: four columns, as the split's
 * own keys step it. */
const LEFT_STEP = 4;

/** The split the store remembers, and the one the page draws in `columns`: the Overview's width is
 * the split, and the History keeps at least `SPLIT_GAP` columns less the divider's one. Something
 * that is not a count of columns at all is the default. */
const rememberedSplit = (value: string | null): number =>
  value !== null && /^\d+$/.test(value.trim()) ? Number(value) : SPLIT_DEFAULT;
const splitWithin = (columns: number, page: number): number => Math.max(SPLIT_MIN, Math.min(page - SPLIT_GAP, columns));

/** Whether the page draws the Overview and the History side by side: at `WIDE_COLUMNS` or more.
 * Below that, and on the Diff's own full-width tab, it draws one pane as it always has. */
const isWide = (columns: number): boolean => columns >= WIDE_COLUMNS;

/** `text` without its first `columns` cells, cut on a character's edge: a character wider than a
 * cell is kept or dropped whole. */
function dropLeft(text: string, columns: number): string {
  let at = 0;
  let used = 0;
  while (at < text.length && used < columns) {
    const cluster = clusterAt(text, at);
    used += clusterWidth(cluster);
    at = clusterEnd(cluster);
  }
  return text.slice(at);
}

/** `row` without its first `columns` cells: what a preformatted row shows once `←`/`→` have stepped
 * the code under the pane. */
function cutLeft(row: Line, columns: number): Line {
  if (columns <= 0) return row;
  const out: Line = [];
  let skipped = 0;
  for (const span of row) {
    const width = widthOf(span.text);
    if (skipped + width <= columns) {
      skipped += width;
      continue;
    }
    out.push({ text: dropLeft(span.text, columns - skipped), style: span.style });
    skipped = columns;
  }
  return out;
}

/**
 * The Links list's groups, in the order the Relation Graph weighs them: what closes this Item,
 * then its parent and sub-issues, then what only mentions it. A Link that names a parent points
 * the other way, so a parent and a sub-issue are the one group.
 */
type Group = "closing" | "sub-issue" | "mention";

const GROUPS: ReadonlyArray<{ key: Group; title: string }> = [
  { key: "closing", title: "Closing Links" },
  { key: "sub-issue", title: "Parent and sub-issues" },
  { key: "mention", title: "Relates to" },
];

const groupOf = (kind: LinkKind): Group => (kind === "parent" ? "sub-issue" : kind);

/** How a Link reads from this Item, on the right of its row. */
const RELATION: Record<LinkKind, string> = {
  closing: "closes this issue",
  "sub-issue": "sub-issue",
  parent: "parent",
  mention: "mentions",
};

/** How a Link reads from this Item, on the right of its row: each side of a Link says it its own
 * way, so a Link both sides record never reads the other Item's words. */
const relationOf = (row: LinkRow, item: Item): string => {
  if (row.kind === "closing") {
    // On a PR, the other side's Closing Link names this PR, not the issue its own words suppose.
    if (!row.own && item.kind === "pr") return `closes #${item.number}`;
    return row.own ? "closed by this PR" : RELATION.closing;
  }
  // A Link that names a parent points the other way: the Item recording it is a sub-issue of this one.
  if (row.kind === "parent") return row.own ? RELATION.parent : RELATION["sub-issue"];
  return RELATION[row.kind];
};

/** What the header says about a PR's base branch: its octicon and the colour it is drawn in — the
 * terminal's own text colour for a branch to update, red for a conflict — and the words beside it. */
interface Note {
  glyph: string;
  ink: Tone | null;
  word: string;
  tone: Tone;
}

/** One part of the header's flags row: the octicon a mark carries, or none for the words alone. */
interface Part {
  glyph: string | null;
  ink: Tone | null;
  word: string;
  tone: Tone;
}

/** What every screen needs, plus the branch write this page's `U` makes. */
export interface ItemDeps extends ScreenDeps {
  /** The poller, with the per-Item refresh this page asks for on its first draw and on `R`. */
  poller: Pick<Poller, "status" | "refreshItem" | "refreshRepo">;
  /** Merges the PR's base branch into it: the write the website's Update branch button makes. */
  updateBranch: (repo: string, number: number) => Promise<BranchUpdateResult>;
}

/** What the header says about the base branch: a conflict a person resolves, or a branch to bring up to date. */
const noteOf = (item: Item, merge: MergeState | null): Note | null => {
  if (item.kind !== "pr" || item.state !== "OPEN" || merge === null) return null;
  if (merge.mergeable === "CONFLICTING") return { glyph: NF.alert, ink: "bad", word: "conflicts with base", tone: "bad" };
  return behindBase(item, merge) ? { glyph: NF.sync, ink: null, word: "behind base", tone: "muted" } : null;
};

/** The Links list's rows in the order it draws them: group by group, empty groups left out. */
const ordered = (rows: readonly LinkRow[]): LinkRow[] =>
  GROUPS.flatMap((group) => rows.filter((row) => groupOf(row.kind) === group.key));

/** Where a Link's rows start inside the box, in its own columns, the same on every row: the state
 * icon's own column, then a PR's three flag slots, then the title — the ref under it in that one. */
const ICON_COLUMN = 2;
const SLOTS_COLUMN = ICON_COLUMN + 2;
const TITLE_COLUMN = SLOTS_COLUMN + FLAGS_COLUMNS + 2;

/** What stands between a Link's ref and how it reads from this Item, on the row under its title. */
const REF_SEPARATOR = " · ";

/** The narrowest the Links box draws: under this the page leaves no room for a Link, so it draws none. */
const LEAST_COLUMNS = 24;

/**
 * One drawn line of the Links list: a group's title, or one of the two rows a Link takes — the row
 * over it reads `second: false`, the row under it names the Link and how it reads from here.
 */
type LinkLine = { row: LinkRow; at: number; second: boolean };
type ListLine = { heading: string } | LinkLine;

/** The Links list's lines as it draws them: each group's title over its Links, empty groups left out. */
function linesOf(rows: readonly LinkRow[]): ListLine[] {
  const lines: ListLine[] = [];
  let at = 0;
  for (const group of GROUPS) {
    const members = rows.filter((row) => groupOf(row.kind) === group.key);
    if (!members.length) continue;
    lines.push({ heading: group.title });
    for (const row of members) {
      lines.push({ row, at, second: false }, { row, at, second: true });
      at += 1;
    }
  }
  return lines;
}

/** How much of a PR's History tab the detail already holds: what the tab's label counts, a thread
 * nested under its review included. */
const historyCount = (detail: ItemDetail): number =>
  historyEntries(detail).reduce((sum, entry) => sum + 1 + (entry.kind === "review" ? entry.threads.length : 0), 0);

/** A review's state in the website's words: `REVIEW_STATE` in src/web/item.ts. A state GitHub adds
 * later falls back to its own words, so an unknown one never prints an empty line. */
const REVIEW_STATE: Record<string, string> = {
  approved: "approved",
  changes_requested: "changes requested",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
};

const reviewWords = (state: string): string => {
  const kind = state.toLowerCase();
  return REVIEW_STATE[kind] ?? kind.replaceAll("_", " ");
};

/** A review thread as the History draws it: a cursor stop and a fold of its own. */
type ThreadEntry = { kind: "thread"; at: string; key: string; thread: ReviewThread };

/**
 * One event of the History tab: a commit, a comment, a review with a body or with threads, or a review
 * thread. A review carries the threads its first comments started, in thread order.
 */
type HistoryEntry =
  | { kind: "commit"; at: string; key: string; commit: Commit }
  | { kind: "comment"; at: string; key: string; comment: Comment }
  | { kind: "review"; at: string; key: string; review: Review; threads: ThreadEntry[] }
  | ThreadEntry;

/** One review thread as an entry of its own, at its first comment's time. */
function threadEntry(thread: ReviewThread): ThreadEntry {
  const first = thread.comments[0];
  const place = `${first?.path ?? ""}:${first?.line ?? ""}`;
  return { kind: "thread", at: first?.createdAt ?? "", key: `thread:${first?.url ?? `${place}:${first?.createdAt ?? ""}`}`, thread };
}

/**
 * The History tab's entries, newest first: commits, comments, reviews, and review threads at their
 * first comment's time — what the website's `historyHtml` lists, in its order. A thread nests under
 * the review its first comment came from, as GitHub shows it; a reply made later names another,
 * usually empty, review and still stays in the thread. A thread whose review is not in the list is an
 * entry of its own. Each carries the key a refresh finds it by, so the cursor and the folds follow an
 * entry, not a place.
 */
function historyEntries(detail: ItemDetail): HistoryEntry[] {
  const threads = detail.reviewThreads.map(threadEntry);
  const byReview = new Map<string, ThreadEntry[]>();
  for (const thread of threads) {
    const reviewId = thread.thread.comments[0]?.reviewId;
    if (reviewId == null) continue;
    const under = byReview.get(reviewId);
    if (under) under.push(thread);
    else byReview.set(reviewId, [thread]);
  }
  const reviews = detail.reviews
    .map((review) => ({ review, threads: byReview.get(review.id) ?? [] }))
    // GitHub shows a review that only left inline comments: the threads are what it said.
    .filter(({ review, threads }) => review.body.trim() !== "" || threads.length > 0);
  const nested = new Set(reviews.flatMap(({ threads: own }) => own));
  const entries: HistoryEntry[] = [
    ...detail.commits.map((commit): HistoryEntry => ({ kind: "commit", at: commit.committedDate, key: `commit:${commit.oid}`, commit })),
    ...detail.comments.map((comment): HistoryEntry => ({ kind: "comment", at: comment.createdAt, key: `comment:${comment.url}`, comment })),
    ...reviews.map(({ review, threads: own }): HistoryEntry => ({ kind: "review", at: review.submittedAt, key: `review:${review.url}`, review, threads: own })),
    ...threads.filter((thread) => !nested.has(thread)),
  ];
  // Newest first; a tie keeps the order the detail came in, as a stable sort does.
  return entries.sort((a, b) => b.at.localeCompare(a.at));
}

/** Where a thread hangs, as GitHub heads it: the file and line its first comment is on. */
function threadWhere(thread: ReviewThread): string {
  const first = thread.comments[0];
  return first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
}

/** A thread's state, in GitHub's words, after the place it hangs on. */
const threadState = (thread: ReviewThread): string => `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;

/** What an entry's header says past its kind column: the words, and the muted note that follows them. */
interface Headline {
  words: string;
  /** Drawn muted after the words: a thread's state. */
  note: string | null;
}

/** The words after the entry's kind column: what the entry is about. */
function historyHeadline(entry: HistoryEntry): Headline {
  switch (entry.kind) {
    case "commit":
      return { words: `${entry.commit.abbreviatedOid}  ${entry.commit.headline}`, note: null };
    case "comment":
      return { words: entry.comment.author ?? "ghost", note: null };
    case "review":
      return { words: `${entry.review.author ?? "ghost"} · ${reviewWords(entry.review.state)}`, note: null };
    case "thread":
      return { words: threadWhere(entry.thread), note: threadState(entry.thread) };
  }
}

/** What the entry's right edge says: a commit says who made it, then every entry says how old it is. */
function historyAge(entry: HistoryEntry, now: number): string {
  const age = ago(entry.at, now);
  return entry.kind === "commit" ? `${entry.commit.author ?? "ghost"} · ${age}` : age;
}

/** The entry's place on GitHub; a thread's is its first comment's, and a thread with no comments has none. */
const historyUrl = (entry: HistoryEntry): string | null =>
  entry.kind === "commit"
    ? entry.commit.url
    : entry.kind === "comment"
      ? entry.comment.url
      : entry.kind === "review"
        ? entry.review.url
        : (entry.thread.comments[0]?.url ?? null);

/** Whether an entry folds at all: a commit is one line, so it does not. */
const foldsAtAll = (entry: HistoryEntry): boolean => entry.kind !== "commit";

/** Whether an entry starts folded: a resolved thread does, as the website starts it. */
const startsFolded = (entry: HistoryEntry): boolean => entry.kind === "thread" && entry.thread.resolved;

/** The columns the kind takes: its icon, and the space after it. */
const KIND_COLUMNS = 2;

/** How far a thread nested under its review sits past the entries that hold none. */
const NEST_COLUMNS = 2;

/**
 * One block of an entry's body: a thread comment's `author · age` line over the Markdown it said, or
 * the body of a comment or a review, whose header already says who and when.
 */
interface BodyBlock {
  /** The comment's author and age, on a line of its own above the body; null when the header says it. */
  head: string | null;
  /** The columns the Markdown was laid out for, which the draw gives it back. */
  columns: number;
  lines: Line[];
}

/** How many rows a body block takes: its `author · age` line, then its Markdown. */
const blockRows = (block: BodyBlock): number => Math.max(1, block.lines.length) + (block.head === null ? 0 : 1);

/** The column the entries' icons stand in, past the fold marker: the timeline runs down it. */
const iconX = (pane: Rect, depth = 0): number => pane.x + 2 + depth * NEST_COLUMNS;

/** The columns an entry's body starts at, its title's own: past the fold marker and the kind's icon. */
const bodyX = (pane: Rect, depth = 0): number => iconX(pane, depth) + KIND_COLUMNS;

/** The columns an entry's body is laid out for: the pane's, capped to the prose measure, less the
 * columns its header takes and the extra ones a nested thread takes. */
const bodyColumns = (pane: Rect, depth: number): number =>
  Math.max(0, Math.min(pane.columns, PROSE_COLUMNS) - 2 - KIND_COLUMNS - depth * NEST_COLUMNS);

/**
 * The frame an entry's body is laid out on: the same one, its styles told to give every span that
 * asks for no background of its own the panel's. A body drawn with it shows the panel under its
 * text, not just around it.
 */
const panelFrame = (frame: Frame): Frame => ({
  ...frame,
  styles: {
    ...frame.styles,
    style: (input: StyleInput): number => frame.styles.style({ ...input, bg: input.bg ?? palette().panelBg }),
  },
});

/**
 * The body of an unfolded entry, laid out through the same Markdown the Overview draws: a comment
 * or a review body as it is, and a thread as one block per comment — its author and age on a line of
 * their own, the body under them at the entry's full prose width. A review GitHub lists only for the
 * inline threads it started has nothing to say, so it gets no block: with no block it has no rows of
 * its own, and its first thread follows its header the way any other entry's does.
 */
function bodyBlocks(entry: HistoryEntry, frame: Frame, columns: number, lay: Lay, now: number): BodyBlock[] {
  const block = (head: string | null, body: string, width: number): BodyBlock => ({
    head,
    columns: Math.max(4, width),
    lines: lay(frame, body.trim(), Math.max(4, width)).lines,
  });
  if (entry.kind === "comment") return [block(null, entry.comment.body, columns)];
  if (entry.kind === "review") return entry.review.body.trim() === "" ? [] : [block(null, entry.review.body, columns)];
  if (entry.kind !== "thread") return [];
  return entry.thread.comments.map((comment) => block(`${comment.author ?? "ghost"} · ${ago(comment.createdAt, now)}`, comment.body, columns));
}

/** Where the History tab's keys and folds stand: the entries, the folds the owner made, and the cursor. */
interface HistoryView {
  /** The entries as `historyEntries` lists them; a review holds the threads it started. */
  entries: HistoryEntry[];
  /** The folds the owner chose, by entry key: a thread they never folded keeps the fold it starts with. */
  folds: Map<string, boolean>;
  /** The stop the keys are on, and its key, so a refresh keeps the cursor while the entry is there. */
  cursor: number;
  cursorKey: string | null;
  /** The first entry line on screen. */
  top: number;
  /** How many stops `d` or `u` move through: half of what shows, at least one. */
  page: number;
}

/** One stop the History's cursor moves through: an entry, and how deep it sits — a thread under the
 * review that started it sits one level in. */
interface HistoryStop {
  entry: HistoryEntry;
  depth: number;
}

/** Whether an entry is folded now: the owner's choice, or the fold the entry starts with. */
const foldedIn = (view: HistoryView, entry: HistoryEntry): boolean => view.folds.get(entry.key) ?? startsFolded(entry);

/**
 * The stops the History's cursor moves through, in drawing order: every entry, and under an unfolded
 * review the threads it started — a review's fold takes its threads off the screen, so the keys leave
 * them too.
 */
function historyStops(view: HistoryView): HistoryStop[] {
  const stops: HistoryStop[] = [];
  for (const entry of view.entries) {
    stops.push({ entry, depth: 0 });
    if (entry.kind !== "review" || foldedIn(view, entry)) continue;
    for (const thread of entry.threads) stops.push({ entry: thread, depth: 1 });
  }
  return stops;
}

/** Puts the History tab's cursor on a stop, and keeps its key: a refresh finds the entry by it. */
function cursorTo(view: HistoryView, at: number): void {
  const stops = historyStops(view);
  view.cursor = Math.max(0, Math.min(Math.max(0, stops.length - 1), at));
  view.cursorKey = stops[view.cursor]?.entry.key ?? null;
}

/** How many lines a stop takes drawn: its header, its body when it is unfolded, and the blank line after it. */
function entryHeight(stop: HistoryStop, view: HistoryView, frame: Frame, pane: Rect, lay: Lay, now: number): number {
  const { entry, depth } = stop;
  if (!foldsAtAll(entry) || foldedIn(view, entry)) return 2;
  const blocks = bodyBlocks(entry, frame, bodyColumns(pane, depth), lay, now);
  return 2 + blocks.reduce((sum, block) => sum + blockRows(block), 0);
}

/** The icon an entry leads with in its kind column, and the tone its state asks for; the kinds with
 * no state of their own are drawn muted, as the kind word they stand in for was. */
function historyMark(entry: HistoryEntry): { glyph: string; tone: Tone | null } {
  switch (entry.kind) {
    case "commit":
      return { glyph: NF.commit, tone: null };
    case "comment":
      return { glyph: NF.comment, tone: null };
    case "thread":
      return { glyph: NF.thread, tone: null };
    case "review": {
      const mark = reviewStateMark(entry.review.state);
      return { glyph: mark.glyph, tone: mark.tone };
    }
  }
}

/** One entry's header: the fold marker and the kind in their columns, what the entry is about with
 * its muted note, and the age at the right edge — over a band while the cursor is on it, as every TUI
 * list draws it. A nested thread's header sits indented, under the review that started it. */
function drawEntryHead(frame: Frame, pane: Rect, stop: HistoryStop, folded: boolean, focused: boolean, y: number, now: number): void {
  const { entry, depth } = stop;
  // A tall entry scrolled up past the pane's top edge has its header out of sight.
  if (y < pane.y || y >= pane.y + pane.rows) return;
  const { styles, theme } = frame;
  const { focusBg, tone } = palette();
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
  const row: Rect = { x: pane.x, y, columns: pane.columns, rows: 1 };
  if (focused) text(frame, pane.x, y, " ".repeat(pane.columns), paint({}), row);
  text(frame, pane.x + depth * NEST_COLUMNS, y, !foldsAtAll(entry) ? " " : folded ? FOLD.closed : FOLD.open, paint(theme.muted), row);
  const mark = historyMark(entry);
  text(frame, iconX(pane, depth), y, mark.glyph, paint(mark.tone === null ? theme.muted : { fg: tone[mark.tone] }), row);
  const titleX = bodyX(pane, depth);
  const age = historyAge(entry, now);
  const ageX = pane.x + pane.columns - widthOf(age);
  const headline = historyHeadline(entry);
  const room = ageX - titleX - 1;
  if (room > 1) {
    const words = truncate(headline.words, room);
    text(frame, titleX, y, words, paint({}), row);
    // The note follows the words whole: a place too narrow for both keeps the words alone.
    if (headline.note !== null && words === headline.words) {
      const noteX = titleX + widthOf(words) + 3;
      if (noteX < ageX - 1) text(frame, noteX, y, truncate(headline.note, ageX - noteX - 1), paint(theme.muted), row);
    }
  }
  text(frame, Math.max(titleX, ageX), y, age, paint(theme.muted), row);
}

/**
 * One entry's body, indented under its header, from the top of the row below it; the pane clips it.
 * A comment's or a review's body sits on the panel, as the website's `.comment` card does, and so does
 * every comment of a thread under its own `author · age` line.
 */
function drawEntryBody(frame: Frame, pane: Rect, view: HistoryView, stop: HistoryStop, y: number, panel: Lay, now: number): void {
  const { entry, depth } = stop;
  if (!foldsAtAll(entry) || foldedIn(view, entry)) return;
  const { panelBg } = palette();
  const muted = frame.styles.style({ ...frame.theme.muted, bg: panelBg });
  const band = frame.styles.style({ bg: panelBg });
  const x = bodyX(pane, depth);
  // The panel runs out to the pane's edge, past the prose's measure: its band says the entry, not
  // the line, as the row's own band says the cursor.
  const banded = Math.max(0, pane.x + pane.columns - x);
  const bottom = pane.y + pane.rows;
  let at = y;
  for (const block of bodyBlocks(entry, panelFrame(frame), bodyColumns(pane, depth), panel, now)) {
    if (at >= bottom) return;
    // The block's top may sit above the pane, where its entry is scrolled partly out of sight: the
    // pane clips those rows, so the first row it draws takes the offset they took.
    const top = Math.max(at, pane.y);
    // The panel's band: the entry's whole text column, on every row the block takes — the author's,
    // the blank and the wrapped ones included — so it runs from the title out to the pane's edge.
    const end = Math.min(at + blockRows(block), bottom);
    for (let row = top; row < end; row += 1) text(frame, x, row, " ".repeat(banded), band, pane);
    let bodyY = at;
    if (block.head !== null) {
      if (at >= pane.y) text(frame, x, at, block.head, muted, pane);
      bodyY += 1;
    }
    if (bodyY < bottom) {
      const first = Math.max(bodyY, pane.y);
      drawLines(frame, { x, y: first, columns: block.columns, rows: bottom - first }, block.lines, first - bodyY);
    }
    at += blockRows(block);
  }
}

/**
 * Draws the History tab: the `newest first` line, then the entries top to bottom, the cursor's entry
 * banded and every body under its own header. The pane is scrolled so the cursor's whole entry shows
 * while it fits, as the other lists scroll to their focus.
 */
function drawHistory(frame: Frame, pane: Rect, view: HistoryView, now: number, panel: Lay): void {
  const muted = frame.styles.style(frame.theme.muted);
  if (pane.rows < 1) return;
  if (!view.entries.length) {
    text(frame, pane.x, pane.y, "nothing yet", muted, pane);
    return;
  }
  const words = "newest first";
  text(frame, pane.x + Math.max(0, pane.columns - widthOf(words)), pane.y, words, muted, pane);
  const content: Rect = { x: pane.x, y: pane.y + 1, columns: pane.columns, rows: pane.rows - 1 };
  if (content.rows < 1) return;

  const stops = historyStops(view);
  // The heights are the bodies' own, laid out on the panel frame the bodies draw with: measured and
  // drawn from one cache, so a frame drawn again lays and converts nothing.
  const heights = stops.map((stop) => entryHeight(stop, view, panelFrame(frame), content, panel, now));
  const offsets: number[] = [];
  let lines = 0;
  for (const height of heights) {
    offsets.push(lines);
    lines += height;
  }

  cursorTo(view, view.cursor);
  view.page = pageOf(content.rows);
  const height = Math.min(heights[view.cursor] ?? 1, content.rows);
  view.top = clampListTop({ top: view.top, rows: content.rows, total: lines }, offsets[view.cursor] ?? 0, height);

  // The timeline: one muted line down the icons' column, from the first entry's icon to the last
  // one's, through the bodies and the blank rows between them. It scrolls with the entries, and
  // the icons are drawn over it, so each sits on the line. A thread nested under its review takes
  // no part of it: the line says which entries stand on their own.
  const nested = new Set<number>();
  for (const [i, stop] of stops.entries()) {
    if (stop.depth === 0) continue;
    for (let at = offsets[i]!; at < offsets[i]! + heights[i]!; at += 1) nested.add(at);
  }
  const timeline = frame.styles.style(frame.theme.muted);
  for (let at = offsets[0] ?? 0; at <= (offsets.at(-1) ?? 0); at += 1) {
    if (nested.has(at)) continue;
    const y = content.y + at - view.top;
    if (y >= content.y && y < content.y + content.rows) text(frame, iconX(content), y, "│", timeline, content);
  }

  for (const [i, stop] of stops.entries()) {
    const start = offsets[i]!;
    const y = content.y + start - view.top;
    if (y + heights[i]! <= content.y) continue;
    if (y >= content.y + content.rows) break;
    drawEntryHead(frame, content, stop, foldedIn(view, stop.entry), i === view.cursor, y, now);
    drawEntryBody(frame, content, view, stop, y + 1, panel, now);
  }
}

/**
 * The Item page: `repo#number` as one screen of the stack. It shows the cached detail at once and
 * asks GitHub for a fresher one as the website's route does, so a cold Item fills in on its own.
 */
export function itemScreen(deps: ItemDeps, repo: string, number: number): Screen {
  const state = {
    tab: "overview" as Tab,
    /** The Overview body's first line on screen, and how far it can go. */
    top: 0,
    max: 0,
    /** How many rows of the body `d` or `u` move through: half of what shows, at least one. */
    page: 5,
    /** The Links list: whether it is over the page, the Link its keys are on, and its first drawn line. */
    links: { open: false, focus: 0, top: 0 },
    /** Whether `U`'s question waits for its answer. */
    confirming: false,
    /** What the last write said: the footer says it until the next key. */
    notice: null as string | null,
    /** Whether a reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** Whether `U`'s branch write is in flight: a second one would write the same branch twice. */
    updating: false,
    /** What the page knows about an Item that will not arrive: the word it draws, or null while one may. */
    missing: null as string | null,
    /** A `g` that a second key makes `gg` or a tab chord. */
    halfG: false,
    /** The Overview's columns on the wide page, as the owner last set them: what the store
     * remembered, and what `<`, `>` and the mouse move. */
    split: rememberedSplit(deps.store.setting(SPLIT_SETTING)),
    /** Whether the Overview wraps its preformatted lines: the store's, until `w` turns it the other
     * way. With it off each code line is one row, cut at the pane's edge. */
    wrap: deps.store.setting(OVERVIEW_WRAP_SETTING) !== "off",
    /** How far the Overview's code is stepped sideways with wrapping off: the columns before it, and
     * how far it can go, as the last draw found it. A wrapped body has nothing off to the side. */
    left: 0,
    leftmost: 0,
    /** Whether the mouse holds the split: a press on the divider starts it, a drag moves it, and the
     * button's let-go ends it. */
    dragging: false,
    /** The body's columns as the last frame drew it: what says the page has its two panes. */
    columns: 0,
  };
  /** Whether the first draw has already asked the poller for this Item. */
  let asked = false;
  /** The Diff's view of this PR, built once: switching tabs and coming back keeps its scroll, its
   * folds and its focus. */
  let diffView: DiffView | null = null;
  /** The detail the view was built from, and what that detail said, so a draw that changes nothing
   * rebuilds nothing. */
  let diffFrom: ItemDetail | null = null;
  let diffStamp = "";

  const detailNow = (): ItemDetail | null => deps.store.getItem(repo, number)?.value ?? null;
  /** The Item the page draws: the detail's once it lands, else the one the repository's listing
   * carries, which holds the header and the Overview's body. Null when the listing has it not. */
  const itemNow = (): Item | null => detailNow()?.item ?? deps.store.itemSummary(repo, number);
  const hasDiff = (): boolean => itemNow()?.kind === "pr";
  /** Whether the Allowlist holds this repository: one outside it is never fetched. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(repo);

  /** What the Diff's view was built from: the files GitHub sent and the commit the PR's head is at.
   * A refresh that says the same thing reuses the view, scroll and all. */
  const stampOf = (detail: ItemDetail): string => {
    const commit = detail.commits.at(-1)?.oid ?? "";
    const files = detail.files.map((file) => `${file.path}\u0000${file.additions}\u0000${file.deletions}\u0000${file.patch ?? ""}`);
    return `${commit}\u0000${files.join("\u0001")}`;
  };

  /**
   * The Diff's view of a PR's files: the store's remembered choices the first time, and the view's
   * own after that, so a refresh that rebuilds it keeps the choices the owner made.
   */
  function diffFor(detail: ItemDetail): DiffView {
    // The same detail object says the same thing: no stamp to build for it.
    if (diffView !== null && detail === diffFrom) return diffView;
    const stamp = stampOf(detail);
    if (diffView !== null && stamp === diffStamp) {
      diffFrom = detail;
      return diffView;
    }
    const remembered: DiffRemembered =
      diffView === null
        ? {
            view: deps.store.setting(DIFF_VIEW_SETTING),
            tree: deps.store.setting(DIFF_TREE_SETTING),
            wrap: deps.store.setting(DIFF_WRAP_SETTING),
            width: deps.store.setting(DIFF_TREE_WIDTH_SETTING),
          }
        : {
            view: diffView.split === null ? null : diffView.split ? "split" : "stacked",
            tree: diffView.treeShown ? "shown" : "hidden",
            wrap: diffView.wrap ? "on" : "off",
            width: diffView.treeWidth === null ? null : String(diffView.treeWidth),
          };
    diffView = createDiffView(detail.files, {
      remembered,
      remember: (key, value) => deps.store.putSetting(key, value),
      repo: detail.item.repo,
      commit: detail.commits.at(-1)?.oid ?? null,
    });
    diffStamp = stamp;
    diffFrom = detail;
    return diffView;
  }

  /** Every Link this Item has, as its page lists and counts them: one row per Item the Links name. */
  const rowsOf = (item: Item): LinkRow[] => linkRows(item, deps.store.incomingLinks(item.repo, item.number));

  /** Sets the split to `columns`, within what this page's own columns allow, and remembers it for the
   * next Item and the next start: the page's columns are the frame's less the margin on each side. */
  function splitTo(frame: Frame, columns: number): true {
    state.split = splitWithin(columns, frame.rect.columns - 2);
    deps.store.putSetting(SPLIT_SETTING, String(state.split));
    return true;
  }

  /** Whether the page draws the Overview and the History side by side at `columns` body columns. */
  const panes = (columns: number): boolean => isWide(columns) && state.tab !== "diff";

  /** The Overview's columns as this frame draws them: the split clamped to what the page's own
   * columns — the frame's less the margin on each side — allow. The keys step from these, so the
   * first key on a split the page had to clamp still moves the divider the whole step. */
  const drawnSplit = (frame: Frame): number => splitWithin(state.split, frame.rect.columns - 2);

  /**
   * The mouse on the wide page: the left button on the divider's column takes the split, a drag
   * moves it, and letting go ends the drag and remembers where it went. The wheel and a click
   * anywhere else are nothing new, so the page says it answered nothing.
   */
  function mouseKey(input: Key, frame: Frame): boolean {
    const mouse = input.mouse;
    if (mouse === undefined || !panes(frame.rect.columns)) return false;
    // The page starts one column in from the frame on each side: the divider stands at the split's
    // own column, which the last frame drew.
    const page = frame.rect.columns - 2;
    const divider = frame.rect.x + 1 + drawnSplit(frame);
    if (mouse.button !== "left") return false;
    if (mouse.action === "press") {
      state.dragging = mouse.x === divider;
      return state.dragging;
    }
    if (!state.dragging) return false;
    if (mouse.action === "drag") {
      state.split = splitWithin(mouse.x - frame.rect.x - 1, page);
      return true;
    }
    if (mouse.action === "release") {
      state.dragging = false;
      deps.store.putSetting(SPLIT_SETTING, String(state.split));
      return true;
    }
    return false;
  }

  /** What the footer says this page's keys do: only the tabs the Item has, the split's keys only
   * while this frame draws both panes, `U` only where it writes a branch behind its base, and how
   * many Links the page lists. On the Diff tab the Diff's own keys stand in for them, since it
   * answers more of the page's than the page does there. */
  const keysLine = (): string => {
    const detail = detailNow();
    const item = itemNow();
    if (state.tab === "diff" && item?.kind === "pr") return DIFF_HINTS;
    if (state.tab === "history") return HISTORY_HINTS;
    const tabs = item?.kind === "pr" ? "1/2/3" : "1/2";
    const parts = [`${tabs} tabs`, "j k scroll"];
    if (panes(state.columns)) parts.push("< > = split");
    parts.push("w wrap");
    parts.push(`L Links (${item ? rowsOf(item).length : 0})`);
    if (item !== null && behindBase(item, detail?.merge ?? null)) parts.push("U update branch");
    return parts.join(" · ");
  };

  /** Asks GitHub for this Item as the website's route does; `listing` adds the repository listing `R` reloads. */
  async function refresh(force: boolean, listing: boolean): Promise<void> {
    state.reloading = true;
    // A retry of an Item that did not arrive: the body says loading until the answer lands.
    state.missing = null;
    deps.redraw();
    const known = detailNow()?.item.kind ?? deps.store.itemSummary(repo, number)?.kind;
    // The kind is unknown for an Item never listed: try a PR, then an issue.
    for (const kind of known ? [known] : (["pr", "issue"] as const)) {
      await deps.poller.refreshItem(repo, kind, number, force ? { force: true } : undefined);
      if (deps.store.getItem(repo, number)) break;
    }
    if (listing) await deps.poller.refreshRepo(repo);
    // A tracked repository whose fetch came back with nothing, and no rate limit to blame, has
    // no such Item: the page says so instead of waiting for one that will never arrive.
    const waiting = deps.poller.status().backedOffUntil !== null;
    state.missing = isTracked() && !waiting && deps.store.getItem(repo, number) === null ? NOT_FOUND : null;
    state.reloading = false;
    deps.redraw();
  }

  /** `U`'s answer: the same write the website's button makes, and its result in the footer. */
  async function update(item: Item): Promise<void> {
    state.updating = true;
    let result: BranchUpdateResult;
    try {
      result = await deps.updateBranch(item.repo, item.number);
    } catch (error) {
      result = { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
    state.updating = false;
    state.notice = result.status === "updated" ? "Branch updated" : result.message;
    deps.redraw();
  }

  /** Caches the Overview's Markdown laid out for this width, once per frame's styles. */
  const lay = markdownLines();

  /** The History's bodies on the panel, in a lay of its own: a laid-out Markdown keeps the styles it
   * was made with, and the panel's colour is one of them, so each palette gets a fresh one. */
  let panels: { scheme: Palette; lay: Lay } | null = null;
  const panelLay = (): Lay => {
    if (panels?.scheme !== palette()) panels = { scheme: palette(), lay: markdownLines() };
    return panels.lay;
  };

  /** The History tab's view: what the tab keeps between draws and between refreshes. */
  let historyView: HistoryView | null = null;

  /**
   * The History tab's entries for this detail. The layouts are the Markdown cache's, so the entries
   * are built again from what GitHub sent every time, and only what outlives them is kept here: the
   * folds the owner made, the cursor's entry by its key, and the scroll.
   */
  function historyFor(detail: ItemDetail): HistoryView {
    const entries = historyEntries(detail);
    const view = historyView ?? (historyView = { entries, folds: new Map(), cursor: 0, cursorKey: null, top: 0, page: 5 });
    view.entries = entries;
    // A refresh that kept the cursor's entry keeps the cursor on it; one that dropped it leaves the
    // cursor where it stood, on whatever entry took that place.
    const at = view.cursorKey === null ? 0 : historyStops(view).findIndex((stop) => stop.entry.key === view.cursorKey);
    cursorTo(view, at >= 0 ? at : view.cursor);
    return view;
  }

  /** The header: the state and the ref, the title, then the flags, the base-branch note and the Links.
   * It draws from the Item alone, so a page the listing carries draws all of it before its detail. */
  function drawHead(frame: Frame, rect: Rect, item: Item, detail: ItemDetail | null, links: number, now: number, y: number, bottom: number): number {
    const { styles, theme } = frame;
    const { tone } = palette();
    const muted = styles.style(theme.muted);
    const row = (at: number): Rect => ({ x: rect.x, y: at, columns: rect.columns, rows: 1 });
    const mark = itemMark(item);
    const ink = styles.style({ fg: tone[mark.tone] });

    text(frame, rect.x, y, mark.glyph, ink, row(y));
    text(frame, rect.x + 2, y, mark.word, styles.style({ fg: tone[mark.tone], bold: true }), row(y));
    const ref = `${item.repo}#${item.number}`;
    const refX = text(frame, rect.x + 2 + widthOf(mark.word) + 2, y, ref, muted, row(y));
    // Who opened it and when, at the right edge, when the ref leaves it room.
    const meta = `${item.author ?? "ghost"} · updated ${ago(item.updatedAt, now)}`;
    const metaX = rect.x + rect.columns - widthOf(meta);
    if (metaX > refX + 1) text(frame, metaX, y, meta, muted, row(y));
    y += 1;

    for (const line of wrap(item.title, rect.columns)) {
      if (y >= bottom) return y;
      text(frame, rect.x, y, line, styles.style({ bold: true }), row(y));
      y += 1;
    }

    // The flags, in the order the sketch draws them: review, checks, Copilot; then what the base
    // branch says; then the Links. A listing's row carries the three flags too, so a page that opens
    // from one draws them before the detail lands; what only the detail says, it says later.
    const listed = detail === null ? inListing(item.repo, item.number) : null;
    const parts: Part[] = [];
    if (item.kind === "pr") {
      // The flags' words are every screen's: the review, the checks and Copilot's Verdict, with the
      // checks counted when the detail's runs are here to count.
      const words = flagWords(
        {
          isDraft: item.isDraft,
          reviewDecision: detail?.reviewDecision ?? listed?.reviewDecision ?? null,
          checks: listed?.checks ?? null,
          copilot: detail?.copilot ?? listed?.copilot ?? null,
        },
        detail?.checks ?? null,
      );
      for (const word of words) parts.push({ ...word, ink: word.tone });
    }
    const note = noteOf(item, detail?.merge ?? null);
    if (note) parts.push(note);
    if (item.kind === "issue") {
      // An Issue says which Issue holds it and whether the owner pinned it, before its Links.
      const parent = item.links.find((at) => at.kind === "parent");
      if (parent) parts.push({ glyph: null, ink: null, word: `sub-issue of #${parent.number}`, tone: "muted" });
      if (deps.store.isPinned(item.repo, item.number)) parts.push({ glyph: null, ink: null, word: "pinned on Home", tone: "muted" });
    }
    if (links) parts.push({ glyph: null, ink: null, word: `${links} ${links === 1 ? "Link" : "Links"}`, tone: "muted" });
    if (!parts.length) return y;

    let x = rect.x;
    for (const [i, part] of parts.entries()) {
      if (i) x = text(frame, x, y, " · ", muted, row(y));
      // A glyph keeps a space before its word, as the Preview's flags row draws it.
      if (part.glyph) {
        text(frame, x, y, part.glyph, styles.style(part.ink ? { fg: tone[part.ink] } : {}), row(y));
        x += 2;
      }
      x = text(frame, x, y, truncate(part.word, Math.max(0, rect.x + rect.columns - x)), styles.style({ fg: tone[part.tone] }), row(y));
    }
    return y + 1;
  }

  /** Draws the Overview into `screenful`, its body laid out in `columns`, under its `rule`: the body
   * from `state.top`, the rule's marker for the lines above, the marker on the row the pane keeps for
   * the lines below, and the page's own empty state. It owns the Overview's scroll — the clamp, the
   * page and the maximum — so the wide page and the single pane both keep it one way. A body laid
   * with wrapping off cuts each preformatted row at the pane's edge and steps it `state.left` columns
   * to the left: the prose around it always wraps, and never moves. */
  function drawOverview(frame: Frame, rule: Rect, screenful: Rect, item: Item, columns: number): void {
    const muted = frame.styles.style(frame.theme.muted);
    const laid = lay(frame, item.body.trim(), columns, state.wrap);
    const rows = laid.lines;
    state.leftmost = Math.max(0, laid.wide - columns);
    if (state.left > state.leftmost) state.left = state.leftmost;
    // While the body has more lines than the pane can show, the pane keeps its last row for the
    // marker that says so, as the Preview keeps its box's bottom border: no body line is drawn
    // under that row. A pane one row tall keeps its row for the body it has: nowhere to mark.
    const marked = rows.length > screenful.rows && screenful.rows > 1;
    const pane: Rect = { ...screenful, rows: Math.max(0, screenful.rows - (marked ? 1 : 0)) };
    state.page = pageOf(pane.rows);
    state.max = Math.max(0, rows.length - pane.rows);
    if (state.top > state.max) state.top = state.max;
    // How far the Overview has scrolled, centred on the rule under its title, as the Preview says it.
    if (state.top > 0) drawScrollMark(frame, rule, "↑", state.top);
    const shown = rows.slice(state.top, state.top + pane.rows);
    for (const [offset, row] of shown.entries()) {
      const line = laid.code[state.top + offset] ? cutLeft(row, state.left) : row;
      let x = pane.x;
      for (const span of line) x = text(frame, x, pane.y + offset, span.text, span.style, pane);
    }
    // What lies below the pane says so on the row kept for it, in a dashed rule of its own: the
    // pane has no bottom border to put the words in, as the Preview's box has.
    const below = Math.max(0, rows.length - state.top - pane.rows);
    if (marked && below > 0) {
      const marker: Rect = { x: pane.x, y: pane.y + pane.rows, columns: pane.columns, rows: 1 };
      text(frame, marker.x, marker.y, "╌".repeat(marker.columns), muted, marker);
      drawScrollMark(frame, marker, "↓", below);
    }
    if (!item.body.trim() && pane.rows > 0) text(frame, pane.x, pane.y, "empty", muted, pane);
  }

  /** The two panes' titles, where the tabs stand under `WIDE_COLUMNS`: each pane's own name, the
   * focused one in the accent tone and the other dimmed, and the Diff's tab at the page's right. */
  function drawPaneTitles(frame: Frame, rect: Rect, item: Item, overview: Rect, history: Rect, y: number): void {
    const { styles, theme } = frame;
    const row: Rect = { x: rect.x, y, columns: rect.columns, rows: 1 };
    const title = (tab: Tab): number => styles.style(tab === state.tab ? theme.primary : theme.muted);
    text(frame, overview.x, y, truncate(` 1 ${TAB_LABEL.overview} `, overview.columns), title("overview"), row);
    text(frame, history.x, y, truncate(` 2 ${TAB_LABEL.history} `, history.columns), title("history"), row);
    if (item.kind !== "pr") return;
    const label = ` 3 ${TAB_LABEL.diff} `;
    text(frame, Math.max(rect.x, rect.x + rect.columns - widthOf(label)), y, label, styles.style(theme.muted), row);
  }

  /** The tabs, the active one boxed. A tab's label counts only what the detail carries, so a page
   * without one draws the tab's name alone. */
  function drawTabs(frame: Frame, rect: Rect, item: Item, detail: ItemDetail | null, y: number): void {
    const { styles, theme } = frame;
    const row: Rect = { x: rect.x, y, columns: rect.columns, rows: 1 };
    let x = rect.x;
    for (const tab of TABS) {
      if (tab === "diff" && item.kind !== "pr") continue;
      const label = ` ${TABS.indexOf(tab) + 1} ${tabLabel(tab, detail)} `;
      const style = tab === state.tab ? styles.style({ inverse: true }) : styles.style(theme.muted);
      x = text(frame, x, y, truncate(label, Math.max(0, rect.x + rect.columns - x)), style, row) + 2;
    }
  }

  /**
   * The Links list, over the body pane, under the header and the tabs: one Link takes two rows — its
   * title, then the row under it naming it and how it reads from here — under its group's heading.
   * The box is as wide as the widest of those rows, its heading or its own title, never wider than
   * the page leaves and never narrower than `LEAST_COLUMNS`: its left edge stays where it is. A box
   * with no room for one whole Link — its two rows — does not draw at all.
   */
  function drawLinks(frame: Frame, pane: Rect, bottom: number, rows: readonly LinkRow[], item: Item): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    const lines = linesOf(rows);
    const label = `Links of ${repo}#${number}`;
    const count = `${rows.length} ${rows.length === 1 ? "Link" : "Links"}`;
    // What the box is as wide as, past its borders: each Link's title row and the row under it, a
    // group's heading, and its own title with the count at its right end.
    const content = Math.max(
      widthOf(` ${label} `) + widthOf(count) + 3,
      ...GROUPS.map((group) => widthOf(group.title)),
      ...rows.flatMap((row) => [
        TITLE_COLUMN + widthOf(deps.store.itemSummary(row.repo, row.number)?.title ?? ""),
        TITLE_COLUMN + widthOf(`${row.repo}#${row.number}`) + widthOf(REF_SEPARATOR) + widthOf(relationOf(row, item)),
      ]),
    );
    const columns = Math.min(Math.max(content + 2, LEAST_COLUMNS), Math.max(0, pane.columns - 4));
    const box: Rect = { x: pane.x + 2, y: pane.y, columns, rows: Math.min(lines.length + 2, Math.max(0, bottom - pane.y)) };
    if (columns < LEAST_COLUMNS || box.rows < 4) return;
    const inner = overlay(frame, box, { style: styles.style(theme.border) }, pane);
    // The box's own title row says what it lists, and how many Links it holds.
    text(frame, box.x + 2, box.y, truncate(` ${label} `, Math.max(0, box.columns - 4)), styles.style({ bold: true }), box);
    text(frame, Math.max(box.x + 2, box.x + box.columns - 2 - widthOf(count)), box.y, count, muted, box);

    // The cache can shrink under the open list: the focus follows the Links that remain.
    const focus = Math.max(0, Math.min(state.links.focus, rows.length - 1));
    state.links.focus = focus;
    const at = Math.max(0, lines.findIndex((line) => "row" in line && line.at === focus && !line.second));
    // The list scrolls so the whole focused Link — both of its rows — stays in the box.
    state.links.top = clampListTop({ top: state.links.top, rows: inner.rows, total: lines.length }, at, 2);

    const shown = lines.slice(state.links.top, state.links.top + inner.rows);
    for (const [offset, line] of shown.entries()) {
      const y = inner.y + offset;
      if ("heading" in line) text(frame, inner.x, y, line.heading, styles.style(theme.heading), inner);
      else drawLink(frame, inner, line, y, line.at === focus, item);
    }
  }

  /** The PR a Link names, as its repository's cached listing carries it: the fields its three flag
   * slots read. A Link to an Issue, or to a PR only its own page holds, has none. */
  const inListing = (at: string, n: number): ListedPR | null =>
    deps.store.getRepo(at)?.value.openPRs.find((pr) => pr.number === n) ?? null;
  const listedPR = (row: LinkRow): ListedPR | null => inListing(row.repo, row.number);

  /**
   * One of a Link's two rows. The row over it carries the state of the Item it names when the cache
   * knows it, a PR's three flag slots, and the title; the row under it names the Link and how it
   * reads from here, its icon's column left blank. A focused Link paints both of its rows.
   */
  function drawLink(frame: Frame, inner: Rect, line: LinkLine, y: number, focused: boolean, item: Item): void {
    const { styles, theme } = frame;
    const { row, second } = line;
    const { focusBg, tone: ink } = palette();
    const known = deps.store.itemSummary(row.repo, row.number);
    const mark = known ? itemMark(known) : null;
    const tone = ink[mark?.tone ?? "muted"];
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
    if (focused) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), inner);
    if (second) {
      const x = text(frame, inner.x + TITLE_COLUMN, y, `${row.repo}#${row.number}`, paint({ fg: tone }), inner);
      const relationX = text(frame, x, y, REF_SEPARATOR, paint(theme.muted), inner);
      const room = Math.max(0, inner.x + inner.columns - relationX);
      text(frame, relationX, y, truncate(relationOf(row, item), room), paint(theme.muted), inner);
      return;
    }
    text(frame, inner.x + ICON_COLUMN, y, mark?.glyph ?? "·", paint({ fg: tone }), inner);
    // Three slots every time, so every row leaves the same column for them and an empty one keeps
    // its width.
    const pr = listedPR(row);
    if (pr) {
      for (const [i, flag] of flagSlots(pr).entries()) {
        if (flag) text(frame, inner.x + SLOTS_COLUMN + i * 2, y, flag.glyph, paint({ fg: ink[flag.tone] }), inner);
      }
    }
    // A Link whose title the cache does not hold yet draws none: the row under it still names it.
    text(frame, inner.x + TITLE_COLUMN, y, truncate(known?.title ?? "", Math.max(0, inner.columns - TITLE_COLUMN)), paint({}), inner);
  }

  /** Draws the page and says how old the Item on it is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    // A repository outside the Allowlist is never fetched: the poller refuses it, so it is not asked.
    if (!asked && isTracked()) {
      asked = true;
      void refresh(false, false);
    }
    const cached = deps.store.getItem(repo, number);
    const detail = cached?.value ?? null;
    const muted = styles.style(theme.muted);
    // The mouse and the split's keys go by what this frame draws: the page's own columns.
    state.columns = body.columns;
    // Mouse reporting follows the panes, so a drag the page left mid-air — `3`, or a page narrowed
    // below `WIDE_COLUMNS` — never gets the release it waits for: the drag ends with the panes, and
    // a later drag with no press since moves nothing.
    if (!panes(state.columns)) state.dragging = false;
    // The Diff's tree holds its own drag, and its edge stops drawing with the tree — `t`, or another
    // tab — so that drag ends where the edge does, the same way.
    if (diffView !== null && !(state.tab === "diff" && diffView.treeShown && detail !== null)) diffView.dragging = false;
    const rect: Rect = { x: body.x + 1, y: body.y, columns: Math.max(0, body.columns - 2), rows: body.rows };
    // An Item the page has said is not there has no age to report: the corner ages data, and there is none.
    const corner = state.missing ? null : cornerText(deps.poller.status(), cached?.fetchedAt ?? null, state.reloading, now);
    const item = itemNow();
    if (item === null) {
      // An Item the page knows will not arrive says so, instead of waiting for one that never comes.
      const word = state.missing ?? (isTracked() ? LOADING : NOT_TRACKED);
      if (rect.rows > 0) text(frame, rect.x, rect.y, word, muted, rect);
      return corner;
    }

    const links = rowsOf(item);
    const bottom = body.y + body.rows;
    const y = drawHead(frame, rect, item, detail, links.length, now, rect.y, bottom);
    // A blank row under the header, then the tab bar and its rule, need three rows before the body.
    if (y + 2 >= bottom) return corner;

    const tabsY = y + 1;
    const top = tabsY + 2;
    const content: Rect = { x: rect.x, y: top, columns: rect.columns, rows: Math.max(0, bottom - top) };
    // A pane the detail fills, and the page has not read yet, says in its own region that it waits.
    const loading = (pane: Rect): void => {
      if (pane.rows > 0) text(frame, pane.x, pane.y, LOADING, muted, pane);
    };

    if (!panes(body.columns)) {
      const rule: Rect = { x: rect.x, y: tabsY + 1, columns: rect.columns, rows: 1 };
      drawTabs(frame, rect, item, detail, tabsY);
      drawRule(frame, rule);
      if (state.tab === "overview") drawOverview(frame, rule, content, item, content.columns);
      else if (state.tab === "diff" && item.kind === "pr") {
        // The Diff draws what GitHub sent: a file with no patch says so itself, and a PR with no files
        // draws nothing at all, so the page adds no empty state of its own.
        if (detail === null) loading(content);
        else if (content.rows > 0) drawDiff(frame, content, diffFor(detail), theme);
      } else if (state.tab === "history") {
        if (detail === null) loading(content);
        else drawHistory(frame, content, historyFor(detail), now, panelLay());
      }
    } else {
      // The split's Overview columns, a muted `│` divider, and the History in what the page has left.
      const columns = splitWithin(state.split, rect.columns);
      const overview: Rect = { ...content, columns };
      const history: Rect = { ...content, x: rect.x + columns + 1, columns: rect.columns - columns - 1 };
      const divider: Rect = { x: rect.x + columns, y: tabsY, columns: 1, rows: bottom - tabsY };
      drawPaneTitles(frame, rect, item, overview, history, tabsY);
      const rule: Rect = { ...overview, y: tabsY + 1, rows: 1 };
      drawRule(frame, rule);
      drawRule(frame, { ...history, y: tabsY + 1, rows: 1 });
      // The divider runs from the titles down past the rules to the page's last row; each pane clips
      // its own drawing to its rect, so nothing of either covers it.
      const between = styles.style(theme.muted);
      for (let at = divider.y; at < bottom; at += 1) text(frame, divider.x, at, "│", between, divider);
      drawOverview(frame, rule, overview, item, columns);
      // The History draws in the whole pane: its ages and its bands reach the page's edge, and its
      // prose keeps the readable measure `drawHistory` caps it to.
      if (detail === null) loading(history);
      else drawHistory(frame, history, historyFor(detail), now, panelLay());
    }

    if (state.links.open && detail !== null) drawLinks(frame, content, bottom, ordered(links), detail.item);
    return corner;
  }

  /** The keys the Links list answers: it holds the page until it closes. */
  function linksKey(input: Key, detail: ItemDetail): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const rows = ordered(rowsOf(detail.item));
    const last = rows.length - 1;
    // The cache can shrink under the open list: the focus follows the Links that remain.
    state.links.focus = Math.max(0, Math.min(state.links.focus, last));
    // The list holds the page: the keys that would leave the page close the list instead.
    if (input.name === "escape" || (plain && (input.text === "h" || input.text === "L" || input.text === "q" || input.text === "?"))) {
      state.links.open = false;
      return true;
    }
    if (input.name === "down" || (plain && input.text === "j")) {
      state.links.focus = Math.max(0, Math.min(last, state.links.focus + 1));
      return true;
    }
    if (input.name === "up" || (plain && input.text === "k")) {
      state.links.focus = Math.max(0, state.links.focus - 1);
      return true;
    }
    if (input.name === "enter" || (plain && input.text === "l")) {
      const row = rows[state.links.focus];
      if (row === undefined) return true;
      state.links.open = false;
      // The Item the Link names goes on top of this one: the breadcrumb shows the stack.
      return { kind: "push", screen: itemScreen(deps, row.repo, row.number) };
    }
    return false;
  }

  /** The Diff's answer as the page's: `o` opens the cursor's line on GitHub, and `y` copies it the
   * way the Overview's `y` copies the Item's link. */
  function diffAnswer(answer: boolean | DiffIntent, frame: Frame): boolean | Intent {
    if (typeof answer === "boolean") return answer;
    if (answer.kind === "open") {
      deps.open(answer.url);
      return true;
    }
    frame.copy(answer.url);
    return { kind: "copied", url: answer.url };
  }

  /** Takes the Diff to the file and the line the thread under the History's cursor hangs on. */
  function revealThread(detail: ItemDetail): void {
    const view = historyFor(detail);
    const entry = historyStops(view)[view.cursor]?.entry;
    const first = entry?.kind === "thread" ? entry.thread.comments[0] : null;
    if (first?.path) revealLine(diffFor(detail), first.path, first.line ?? 0);
  }

  /**
   * The keys the History tab answers. The entry list holds them on its tab, as the Diff holds its
   * own, so `h` folds there instead of going back and `l` folds instead of opening an Item. A commit
   * is one line, so `enter`, `h` and `l` leave it as it is; so does a tab with nothing on it yet.
   */
  function historyKey(input: Key, frame: Frame, detail: ItemDetail | null): boolean | Intent {
    const view = detail ? historyFor(detail) : null;
    const entries = view ? historyStops(view) : [];
    const plain = !input.ctrl && !input.alt;
    const entry = entries[view?.cursor ?? 0]?.entry;
    const to = (at: number): true => {
      if (view !== null) cursorTo(view, at);
      return true;
    };

    if (input.name === "down" || (plain && input.text === "j")) return to((view?.cursor ?? 0) + 1);
    if (input.name === "up" || (plain && input.text === "k")) return to((view?.cursor ?? 0) - 1);
    if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return to((view?.cursor ?? 0) + (view?.page ?? 1));
    if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return to((view?.cursor ?? 0) - (view?.page ?? 1));
    if (plain && input.text === "G") return to(entries.length - 1);

    // `enter`, `h` and `l` fold the entry under the cursor; on a commit, and on an empty tab, they
    // are the tab's keys all the same, so none of them reaches the app.
    if (input.name === "enter" || (plain && (input.text === "h" || input.text === "l"))) {
      if (view !== null && entry !== undefined && foldsAtAll(entry)) view.folds.set(entry.key, !foldedIn(view, entry));
      return true;
    }

    if (plain && input.alone && (input.text === "o" || input.text === "y")) {
      const url = entry ? historyUrl(entry) : null;
      if (!url) return false;
      if (input.text === "o") {
        deps.open(url);
        return true;
      }
      frame.copy(url);
      return { kind: "copied", url };
    }
    return false;
  }

  /** Applies the page's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const detail = detailNow();
    // The footer's last words are the last thing done: any key moves past them.
    state.notice = null;

    // `U`'s question holds every key: `y` writes the branch, and anything else cancels.
    if (state.confirming) {
      state.confirming = false;
      if (detail && plain && alone && input.text === "y") void update(detail.item);
      return true;
    }
    if (state.links.open && detail) return linksKey(input, detail);
    if (input.name === "mouse") {
      // The Diff's own tab hands the mouse to the Diff, which owns the edge between its panes as it
      // owns their keys; everywhere else the page's two panes take it.
      if (state.tab === "diff" && detail?.item.kind === "pr") return diffAnswer(diffKey(diffFor(detail), input), frame);
      return mouseKey(input, frame);
    }

    // A held `z` on the Diff dies with every key the page answers itself, because only `diffKey`
    // forgets it and those keys never reach it: `z 1 3 space` folds, it does not finish a `z space`.
    const forgetChord = (): void => {
      if (diffView === null) return;
      diffView.halfZ = false;
      diffView.halfG = false;
    };

    const tab = (to: Tab): true => {
      state.tab = to;
      state.halfG = false;
      forgetChord();
      return true;
    };
    // A held `g` waits for its chord; anything else forgets it. The page keeps one `g` state: on
    // the Diff tab its second press is the Diff's own `gg`.
    if (plain && input.text === "g") {
      if (!state.halfG) {
        state.halfG = true;
        // The page holds this `g`, so the Diff hears nothing of it: `z g space` folds.
        forgetChord();
        return true;
      }
      state.halfG = false;
      if (state.tab === "diff" && detail?.item.kind === "pr") {
        const view = diffFor(detail);
        // The page's first `g` armed the Diff's as well: this second one takes it to its top.
        view.halfG = true;
        return diffAnswer(diffKey(view, input), frame);
      }
      // `gg` on the History tab is the entry list's first entry, as it is the Diff's first line.
      if (state.tab === "history" && detail) {
        cursorTo(historyFor(detail), 0);
        return true;
      }
      state.top = 0;
      return true;
    }
    if (state.halfG) {
      state.halfG = false;
      if (plain && input.text === "o") return tab("overview");
      if (plain && input.text === "h") return tab("history");
      if (plain && input.text === "d" && hasDiff()) {
        // A thread's `gd` goes further than the tab: the file unfolded, at the line it hangs on.
        if (state.tab === "history" && detail) revealThread(detail);
        return tab("diff");
      }
    }

    if (plain && input.text === "1") return tab("overview");
    if (plain && input.text === "2") return tab("history");
    if (plain && input.text === "3" && hasDiff()) return tab("diff");

    // On its tab the Diff answers its own keys, and keeps the ones it does nothing with out of the
    // app's hands. What it does not answer — `L`, `U`, `R` — falls through to the page's below.
    if (state.tab === "diff" && detail?.item.kind === "pr") {
      const answer = diffKey(diffFor(detail), input);
      if (answer !== false) return diffAnswer(answer, frame);
      if (diffOwns(input)) return true;
    }

    // On its tab the History list answers its own keys, and keeps the ones it does nothing with —
    // `h`, `l` and `enter` — out of the app's hands, as the Diff does.
    if (state.tab === "history") {
      const answer = historyKey(input, frame, detail);
      if (answer !== false) return answer;
    }

    // `tab` cycles the tabs this Item has — so an Issue never lands on the Diff it has no tab for —
    // except that with the two panes drawn it goes between them: they are the page.
    if (input.name === "tab") {
      if (isWide(frame.rect.columns) && state.tab !== "diff") return tab(state.tab === "overview" ? "history" : "overview");
      const cycle = TABS.filter((to) => to !== "diff" || detail?.item.kind === "pr");
      return tab(cycle[(cycle.indexOf(state.tab) + 1) % cycle.length]!);
    }

    // With the two panes drawn, `<` and `>` move the split and `=` puts it back to its default. They
    // are the panes' own keys: below `WIDE_COLUMNS`, and on the Diff, they do nothing.
    if (plain && alone && panes(frame.rect.columns)) {
      if (input.text === "<") return splitTo(frame, drawnSplit(frame) - SPLIT_STEP);
      if (input.text === ">") return splitTo(frame, drawnSplit(frame) + SPLIT_STEP);
      if (input.text === "=") return splitTo(frame, SPLIT_DEFAULT);
    }

    if (state.tab === "overview") {
      const scroll = (to: number): true => {
        state.top = Math.max(0, Math.min(state.max, to));
        return true;
      };
      if (input.name === "down" || (plain && input.text === "j")) return scroll(state.top + 1);
      if (input.name === "up" || (plain && input.text === "k")) return scroll(state.top - 1);
      if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return scroll(state.top + state.page);
      if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return scroll(state.top - state.page);
      if (plain && input.text === "G") return scroll(state.max);
      // `w` is the Overview's own choice, as the Diff's is: preformatted lines wrap, or are one row
      // each cut at the pane's edge, from then on. Nothing is off to the side while they wrap.
      if (plain && alone && input.text === "w") {
        state.wrap = !state.wrap;
        state.left = 0;
        deps.store.putSetting(OVERVIEW_WRAP_SETTING, state.wrap ? "on" : "off");
        return true;
      }
      // `←`/`→` step the code sideways while it does not wrap: the prose beside it stays where it is,
      // and a wrapped body has nothing off to the side to show.
      if (input.name === "left" || input.name === "right") {
        if (state.wrap) return true;
        state.left = Math.max(0, Math.min(state.leftmost, state.left + (input.name === "right" ? LEFT_STEP : -LEFT_STEP)));
        return true;
      }
    }

    if (plain && input.text === "L" && alone && detail) {
      const rows = ordered(rowsOf(detail.item));
      if (!rows.length) return false;
      state.links.open = true;
      state.links.focus = 0;
      state.links.top = 0;
      return true;
    }
    if (plain && input.text === "U" && alone && detail) {
      // Nothing for the branch to catch up on, or no branch at all: the footer says why it wrote
      // nothing, so the key answers on every Item rather than only on the ones it can write.
      if (!behindBase(detail.item, detail.merge)) {
        state.notice = noBranchWrite(detail.item, detail.merge);
        return true;
      }
      // A second `U` while the write runs would write the same branch twice: the footer says so.
      if (state.updating) {
        state.notice = UPDATING_LINE;
        return true;
      }
      state.confirming = true;
      return true;
    }
    if (plain && input.text === "o" && alone && detail) {
      deps.open(detail.item.url);
      return true;
    }
    if (plain && input.text === "y" && alone && detail) {
      frame.copy(detail.item.url);
      // The app raises the popup and retires it on its redraw tick: the page keeps no state for it.
      return { kind: "copied", url: detail.item.url };
    }
    if (plain && input.text === "p" && alone && detail && detail.item.kind === "issue") {
      const { item } = detail;
      const done = deps.store.isPinned(item.repo, item.number)
        ? deps.store.unpin(item.repo, item.number)
        : deps.store.pin(item.repo, item.number) === "pinned";
      if (!done) return false;
      deps.redraw();
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void refresh(true, true);
      return true;
    }
    // TODO: `a` opens the Agent Panel, whose TUI layout waits for the owner's (ADR 0006).
    return false;
  }

  return {
    breadcrumb: () => [`#${number}`],
    draw,
    key,
    hints: () => keysLine(),
    // While the Links list or `U`'s question holds the page the footer is that line alone, and an
    // Item that is not there says its own; otherwise the page's keys are `hints()` and the app adds
    // the keys every screen answers.
    footer: () =>
      state.notice ??
      (state.confirming ? CONFIRM_LINE : state.links.open ? LINKS_KEYS : state.missing ? MISSING_KEYS : null),
    helpTitle: () => `Keys on the ${TAB_LABEL[state.tab]}`,
    help: () =>
      state.missing
        ? MISSING_HELP
        : state.tab === "diff" && hasDiff()
          ? DIFF_TAB_HELP
          : state.tab === "history"
            ? HISTORY_TAB_HELP
            : HELP,
    // Only a screen with an edge to drag takes the mouse: the page's two panes from `WIDE_COLUMNS`
    // up on every tab but the Diff's, and the Diff's own tree, which `t` hides.
    wantsMouse: () => (state.tab === "diff" ? diffView?.treeShown === true : panes(state.columns)),
  };
}

/** A tab's label: the number that opens it, its name, and what the detail already holds for it. */
function tabLabel(tab: Tab, detail: ItemDetail | null): string {
  if (detail === null) return TAB_LABEL[tab];
  if (tab === "history") {
    const n = historyCount(detail);
    return n ? `${TAB_LABEL[tab]} · ${n}` : TAB_LABEL[tab];
  }
  if (tab === "diff") {
    const n = detail.files.length;
    return n ? `${TAB_LABEL[tab]} · ${n} ${n === 1 ? "file" : "files"}` : TAB_LABEL[tab];
  }
  return TAB_LABEL[tab];
}
