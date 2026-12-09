// The Item page in the terminal: a header with the state, the flags and the Links, the tabs over
// one body, and the Links list drawn over them. src/web/item.ts is where the wording and the data
// come from; this module draws what a terminal can hold, and owns what the keys do to what is
// drawn. The chrome, the Item rows and the icons are every screen's.

import { createMarkdown, drawLines, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import type { BranchUpdateResult, CheckRun, Item, ItemDetail, LinkKind, MergeState } from "../github/index.ts";
import { LINK_STRENGTH } from "../github/links.ts";
import { ago } from "../home.ts";
import type { Poller } from "../poller/index.ts";
import { foldRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { cornerText, overlay } from "./chrome.ts";
import { TONE, checksMark, copilotMark, itemMark, reviewMark, type Mark, type Tone } from "./icons.ts";
import { FOCUS_BG } from "./item-list.ts";
import type { HelpEntry, Intent, Screen } from "./screen.ts";

/** What the footer says the keys do; the app adds the ones every screen answers. */
const KEYS_LINE = "1 2 3 tabs · j k scroll · L Links · U update branch · o open · y copy · R reload";

/** The footer while the Links list is over the page, and while `U`'s question waits for its answer. */
const LINKS_KEYS = "Links: j k move · enter open · esc L close";
const CONFIRM_LINE = "Update branch? y/n";

/** What the footer says to a `U` that arrived while the branch write it asked for still runs. */
const UPDATING_LINE = "Update already running";

/** What the page says when the repository is outside the Allowlist, and when the Item is not there. */
const NOT_TRACKED = "not tracked";
const NOT_FOUND = "not found";

/** The keys, and what each does on the Item page. The ones every screen answers are the app's. */
const HELP: readonly HelpEntry[] = [
  ["1 2 3", "Overview / History / Diff"],
  ["g o g h g d", "the same tabs"],
  ["j k, ↑ ↓", "scroll the body"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first line / last line"],
  ["L", "the Links list"],
  ["U", "update the branch when it is behind its base"],
  ["p", "pin or unpin the Issue"],
  ["o", "open on GitHub"],
  ["y", "copy the link"],
  ["R", "reload this Item from GitHub"],
];

type Tab = "overview" | "history" | "diff";

/** The tabs in their order: a PR has all three, an Issue no Diff. */
const TABS: readonly Tab[] = ["overview", "history", "diff"];
const TAB_LABEL: Record<Tab, string> = { overview: "Overview", history: "History", diff: "Diff" };

/** A tab nothing draws yet says which Work Item fills it. */
const PLACEHOLDER: Record<Exclude<Tab, "overview">, string> = {
  history: "History: tui-history draws this tab.",
  diff: "Diff: the Diff mount draws this tab.",
};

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

/** One Link as the list holds it: the Item it points at, the kind seen from this Item, and whose it is. */
interface LinkRow {
  repo: string;
  number: number;
  kind: LinkKind;
  /** Whether this Item's own Links name it, rather than another Item's naming this one. */
  own: boolean;
}

/** How a Link reads from this Item, on the right of its row: a PR's own Closing Link reads the other way. */
const relationOf = (row: LinkRow): string =>
  row.kind === "closing" && row.own ? "closed by this PR" : RELATION[row.kind];

/** What the header says about a PR's base branch: its words, and the colour the sketch draws them in. */
interface Note {
  word: string;
  tone: Tone;
}

export interface ItemDeps {
  store: Store;
  /** `refreshItem` and `refreshRepo` are what `R` forces, and what the first draw asks for. */
  poller: Pick<Poller, "status" | "refreshItem" | "refreshRepo">;
  clock: Clock;
  /** Opens the Item on GitHub; injected so a test never opens a browser. */
  open: (url: string) => void;
  /** Asks for another frame once work a key started has landed. */
  redraw: () => void;
  /** Merges the PR's base branch into it: the write the website's Update branch button makes. */
  updateBranch: (repo: string, number: number) => Promise<BranchUpdateResult>;
}

/** The checks the website counts as failing, passing, or neither yet. */
const FAILED = /fail|error|cancel|timed|action_required/;
const PASSED = /success|passed|neutral|skipped/;

type CheckGroup = "failing" | "pending" | "success";

const groupOfCheck = (check: CheckRun): CheckGroup => {
  const state = (check.conclusion ?? check.status).toLowerCase();
  if (FAILED.test(state)) return "failing";
  return PASSED.test(state) ? "success" : "pending";
};

/**
 * A PR's checks as the header's one flag: the glyph and the colour from icons.ts, and the count
 * the website's summary puts in front of the words, as `1/4 checks failing`.
 */
function checksSummary(checks: readonly CheckRun[]): { mark: Mark; word: string } | null {
  if (!checks.length) return null;
  const counts: Record<CheckGroup, number> = { failing: 0, pending: 0, success: 0 };
  for (const check of checks) counts[groupOfCheck(check)]++;
  const overall: CheckGroup = counts.failing ? "failing" : counts.pending ? "pending" : "success";
  const mark = checksMark(overall === "failing" ? "FAILURE" : overall === "pending" ? "PENDING" : "SUCCESS");
  if (!mark) return null;
  const n = overall === "success" ? checks.length : counts[overall];
  return { mark, word: `${n}/${checks.length} ${mark.word}` };
}

/** Whether GitHub can merge the base branch into this PR's head, and says it is behind it. */
const behindBase = (item: Item, merge: MergeState | null): boolean =>
  item.kind === "pr" &&
  item.state === "OPEN" &&
  merge !== null &&
  merge.mergeable !== "CONFLICTING" &&
  merge.viewerCanUpdateBranch &&
  merge.status === "BEHIND";

/** What the header says about the base branch: a conflict a person resolves, or a branch to bring up to date. */
const noteOf = (item: Item, merge: MergeState | null): Note | null => {
  if (item.kind !== "pr" || item.state !== "OPEN" || merge === null) return null;
  if (merge.mergeable === "CONFLICTING") return { word: "conflicts with base", tone: "bad" };
  return behindBase(item, merge) ? { word: "behind base", tone: "muted" } : null;
};

/**
 * Every Link this Item has: its own, then the ones pointing at it, one row per Item and the
 * strongest kind where two Links name the same one. The Links list and its count both read this.
 */
function linksOf(store: Store, item: Item): LinkRow[] {
  const rows = new Map<string, LinkRow>();
  const add = (repo: string, number: number, kind: LinkKind, own: boolean): void => {
    // A Link that names this Item is the page's own ref: a row for it would push the same Item again.
    if (foldRepo(repo) === foldRepo(item.repo) && number === item.number) return;
    const key = `${foldRepo(repo)}#${number}`;
    const existing = rows.get(key);
    if (existing !== undefined && LINK_STRENGTH[existing.kind] >= LINK_STRENGTH[kind]) return;
    rows.set(key, { repo, number, kind, own });
  };
  for (const link of item.links) add(link.repo, link.number, link.kind, true);
  for (const from of store.incomingLinks(item.repo, item.number)) {
    const at = from.links.find((link) => link.number === item.number && foldRepo(link.repo) === foldRepo(item.repo));
    if (at !== undefined) add(from.repo, from.number, at.kind, false);
  }
  return [...rows.values()];
}

/** The Links list's rows in the order it draws them: group by group, empty groups left out. */
const ordered = (rows: readonly LinkRow[]): LinkRow[] =>
  GROUPS.flatMap((group) => rows.filter((row) => groupOf(row.kind) === group.key));

/** One drawn line of the Links list: a group's title, or a Link and its place in the focus order. */
type ListLine = { heading: string } | { row: LinkRow; at: number };

/** The Links list's lines as it draws them: each group's title over its Links, empty groups left out. */
function linesOf(rows: readonly LinkRow[]): ListLine[] {
  const lines: ListLine[] = [];
  let at = 0;
  for (const group of GROUPS) {
    const members = rows.filter((row) => groupOf(row.kind) === group.key);
    if (!members.length) continue;
    lines.push({ heading: group.title });
    for (const row of members) lines.push({ row, at: at++ });
  }
  return lines;
}

/** How many of a PR's History tab the detail already holds: what the tab's label counts. */
const historyCount = (detail: ItemDetail): number =>
  detail.commits.length + detail.comments.length + detail.reviews.filter((review) => review.body.trim() !== "").length + detail.reviewThreads.length;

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
    markdown: null as ReturnType<typeof createMarkdown> | null,
  };
  /** Whether the first draw has already asked the poller for this Item. */
  let asked = false;

  const detailNow = (): ItemDetail | null => deps.store.getItem(repo, number)?.value ?? null;
  const hasDiff = (): boolean => detailNow()?.item.kind === "pr";
  /** Whether the Allowlist holds this repository: one outside it is never fetched. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(repo);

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
  const lay = (frame: Frame, source: string, columns: number): ReturnType<NonNullable<typeof state.markdown>["lines"]> => {
    state.markdown ??= createMarkdown(frame.styles, frame.theme);
    return state.markdown.lines(source, columns);
  };

  /** The header: the state and the ref, the title, then the flags, the base-branch note and the Links. */
  function drawHead(frame: Frame, rect: Rect, detail: ItemDetail, links: number, now: number, y: number, bottom: number): number {
    const { styles, theme } = frame;
    const { item } = detail;
    const muted = styles.style(theme.muted);
    const row = (at: number): Rect => ({ x: rect.x, y: at, columns: rect.columns, rows: 1 });
    const mark = itemMark(item);
    const ink = styles.style({ fg: TONE[mark.tone] });

    text(frame, rect.x, y, mark.glyph, ink, row(y));
    text(frame, rect.x + 2, y, mark.word, styles.style({ fg: TONE[mark.tone], bold: true }), row(y));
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
    // branch says; then the Links.
    const parts: Array<{ glyph: string | null; word: string; tone: Tone }> = [];
    if (item.kind === "pr") {
      const review = reviewMark({ isDraft: item.isDraft, reviewDecision: detail.reviewDecision });
      if (review) parts.push(review);
      const checks = checksSummary(detail.checks);
      if (checks) parts.push({ glyph: checks.mark.glyph, word: checks.word, tone: checks.mark.tone });
      const copilot = copilotMark(detail.copilot);
      if (copilot) parts.push(copilot);
    }
    const note = noteOf(item, detail.merge);
    if (note) parts.push({ glyph: null, ...note });
    if (links) parts.push({ glyph: null, word: `${links} ${links === 1 ? "Link" : "Links"}`, tone: "muted" });
    if (!parts.length) return y;

    let x = rect.x;
    for (const [i, part] of parts.entries()) {
      if (i) x = text(frame, x, y, " · ", muted, row(y));
      // A glyph keeps a space before its word, as the Preview's flags row draws it.
      if (part.glyph) {
        text(frame, x, y, part.glyph, styles.style({ fg: TONE[part.tone] }), row(y));
        x += 2;
      }
      x = text(frame, x, y, truncate(part.word, Math.max(0, rect.x + rect.columns - x)), styles.style({ fg: TONE[part.tone] }), row(y));
    }
    return y + 1;
  }

  /** The tabs, the active one boxed, and how far the Overview has scrolled on the right. */
  function drawTabs(frame: Frame, rect: Rect, detail: ItemDetail, y: number, shown: number, rows: number): void {
    const { styles, theme } = frame;
    const row: Rect = { x: rect.x, y, columns: rect.columns, rows: 1 };
    let x = rect.x;
    for (const tab of TABS) {
      if (tab === "diff" && detail.item.kind !== "pr") continue;
      const label = ` ${TABS.indexOf(tab) + 1} ${tabLabel(tab, detail)} `;
      const style = tab === state.tab ? styles.style({ inverse: true }) : styles.style(theme.muted);
      x = text(frame, x, y, truncate(label, Math.max(0, rect.x + rect.columns - x)), style, row) + 2;
    }
    if (state.tab !== "overview" || !shown) return;
    const words = `lines ${state.top + 1}–${Math.min(shown, state.top + rows)} of ${shown}`;
    const wordsX = rect.x + rect.columns - widthOf(words);
    // Where the last tab ends: the words go after it, or not at all, as the header's meta line does.
    const tabsEnd = x - 2;
    if (wordsX > tabsEnd + 1) text(frame, wordsX, y, words, styles.style(theme.muted), row);
  }

  /** The Links list, over the body pane, under the header and the tabs: one row per Link, under its group. */
  function drawLinks(frame: Frame, pane: Rect, bottom: number, rows: readonly LinkRow[]): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    const columns = Math.max(0, pane.columns - 4);
    const lines = linesOf(rows);
    const box: Rect = { x: pane.x + 2, y: pane.y, columns, rows: Math.min(lines.length + 2, Math.max(0, bottom - pane.y)) };
    if (columns < 24 || box.rows < 3) return;
    const inner = overlay(frame, box, { style: styles.style(theme.border) });
    // The box's own title row says what it lists, and how many Links it holds.
    const count = `${rows.length} ${rows.length === 1 ? "Link" : "Links"}`;
    text(frame, box.x + 2, box.y, truncate(` Links of ${repo}#${number} `, Math.max(0, box.columns - 4)), styles.style({ bold: true }), box);
    text(frame, Math.max(box.x + 2, box.x + box.columns - 2 - widthOf(count)), box.y, count, muted, box);

    // The cache can shrink under the open list: the focus follows the Links that remain.
    const focus = Math.max(0, Math.min(state.links.focus, rows.length - 1));
    state.links.focus = focus;
    const at = Math.max(0, lines.findIndex((line) => "row" in line && line.at === focus));
    // The list scrolls so the focused Link stays in the box.
    if (at < state.links.top) state.links.top = at;
    else if (at >= state.links.top + inner.rows) state.links.top = at - inner.rows + 1;
    state.links.top = Math.max(0, Math.min(state.links.top, Math.max(0, lines.length - inner.rows)));

    const shown = lines.slice(state.links.top, state.links.top + inner.rows);
    for (const [offset, line] of shown.entries()) {
      const y = inner.y + offset;
      if ("heading" in line) text(frame, inner.x, y, line.heading, styles.style(theme.heading), inner);
      else drawLink(frame, inner, line.row, y, line.at === focus);
    }
  }

  /** One Link: the state of the Item it names when the cache knows it, its ref, its title, its relation. */
  function drawLink(frame: Frame, inner: Rect, row: LinkRow, y: number, focused: boolean): void {
    const { styles, theme } = frame;
    const known = deps.store.itemSummary(row.repo, row.number);
    const mark = known ? itemMark(known) : null;
    const tone = TONE[mark?.tone ?? "muted"];
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: FOCUS_BG } : input);
    if (focused) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), inner);
    text(frame, inner.x + 2, y, mark?.glyph ?? "·", paint({ fg: tone }), inner);
    const ref = `${row.repo}#${row.number}`;
    const titleX = text(frame, inner.x + 4, y, ref, paint({ fg: tone }), inner) + 2;
    const relation = relationOf(row);
    const relationX = Math.max(titleX, inner.x + inner.columns - widthOf(relation));
    if (known && relationX > titleX) text(frame, titleX, y, truncate(known.title, relationX - titleX - 1), paint({}), inner);
    text(frame, relationX, y, truncate(relation, Math.max(0, inner.x + inner.columns - relationX)), styles.style(theme.muted), inner);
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
    const rect: Rect = { x: body.x + 1, y: body.y, columns: Math.max(0, body.columns - 2), rows: body.rows };
    const corner = cornerText(deps.poller.status(), cached?.fetchedAt ?? null, state.reloading, now);
    if (!detail) {
      // An Item the page knows will not arrive says so, instead of waiting for one that never comes.
      const word = state.missing ?? (isTracked() ? "loading…" : NOT_TRACKED);
      if (rect.rows > 0) text(frame, rect.x, rect.y, word, muted, rect);
      return corner;
    }

    const links = linksOf(deps.store, detail.item);
    const bottom = body.y + body.rows;
    const y = drawHead(frame, rect, detail, links.length, now, rect.y, bottom);
    if (y >= bottom) return corner;

    // The body under the tabs, laid out for its width: the tabs say how far it has scrolled, so it
    // is laid out before either is drawn.
    const pane: Rect = { x: rect.x, y: y + 1, columns: rect.columns, rows: Math.max(0, bottom - y - 1) };
    const rows = state.tab === "overview" ? lay(frame, detail.item.body.trim(), pane.columns) : [];
    state.page = Math.max(1, Math.floor(pane.rows / 2));
    state.max = Math.max(0, rows.length - pane.rows);
    if (state.top > state.max) state.top = state.max;
    drawTabs(frame, rect, detail, y, rows.length, pane.rows);

    if (state.tab === "overview") {
      drawLines(frame, pane, rows, state.top);
      if (!detail.item.body.trim() && pane.rows > 0) text(frame, pane.x, pane.y, "empty", muted, pane);
    } else if (pane.rows > 0) {
      text(frame, pane.x, pane.y, PLACEHOLDER[state.tab], muted, pane);
    }

    if (state.links.open) drawLinks(frame, pane, bottom, ordered(links));
    return corner;
  }

  /** The keys the Links list answers: it holds the page until it closes. */
  function linksKey(input: Key, detail: ItemDetail): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const rows = ordered(linksOf(deps.store, detail.item));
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

    const tab = (to: Tab): true => {
      state.tab = to;
      state.halfG = false;
      return true;
    };
    // A held `g` waits for its chord; anything else forgets it.
    if (plain && input.text === "g") {
      if (!state.halfG) {
        state.halfG = true;
        return true;
      }
      state.top = 0;
      state.halfG = false;
      return true;
    }
    if (state.halfG) {
      state.halfG = false;
      if (plain && input.text === "o") return tab("overview");
      if (plain && input.text === "h") return tab("history");
      if (plain && input.text === "d" && hasDiff()) return tab("diff");
    }

    // `tab` cycles the tabs this Item has, so an Issue never lands on the Diff it has no tab for.
    if (input.name === "tab") {
      const cycle = TABS.filter((to) => to !== "diff" || detail?.item.kind === "pr");
      return tab(cycle[(cycle.indexOf(state.tab) + 1) % cycle.length]!);
    }

    if (plain && input.text === "1") return tab("overview");
    if (plain && input.text === "2") return tab("history");
    if (plain && input.text === "3" && hasDiff()) return tab("diff");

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
    }

    if (plain && input.text === "L" && alone && detail) {
      const rows = ordered(linksOf(deps.store, detail.item));
      if (!rows.length) return false;
      state.links.open = true;
      state.links.focus = 0;
      state.links.top = 0;
      return true;
    }
    if (plain && input.text === "U" && alone && detail && behindBase(detail.item, detail.merge)) {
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
    hints: () => state.notice ?? (state.confirming ? CONFIRM_LINE : state.links.open ? LINKS_KEYS : KEYS_LINE),
    help: () => HELP,
  };
}

/** A tab's label: the number that opens it, its name, and what the detail already holds for it. */
function tabLabel(tab: Tab, detail: ItemDetail): string {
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
