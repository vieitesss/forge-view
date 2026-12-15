// The Links overlay of the Item page: the Items a Link names, drawn over the body pane — one Link to
// two rows, under its group's heading — and what its keys do to them. src/github decides
// which Links an Item has, and the page passes them in, with what the cache knows of the Items they
// name; this module owns where they stand in a terminal and which one the keys are on.

import { inset, text, truncate, widthOf, type Frame, type Key, type Rect, type StyleInput } from "tui";

import { linkRows, type Item, type LinkKind, type LinkRow, type ListedPR } from "../github/index.ts";
import { itemMark } from "../marks.ts";
import type { Store } from "../store/index.ts";
import { coverPanes, drawFloatingBox } from "./chrome.ts";
import { markCodes, type PaneSink } from "./encode.ts";
import { drawn, flagSlots } from "./icons.ts";
import { FLAGS_COLUMNS, clampListTop } from "./item-list.ts";
import { palette } from "./palette.ts";
import type { HelpSection, Intent, ItemOpener, PaneIntent } from "./screen.ts";

/** The footer while the Links list is over the page: it holds the page, so it says the whole footer
 * and the app adds nothing to it. */
const LINKS_KEYS = "Links: j k move · enter l open · o y link · esc L close";

/** The `?` section the Links list adds while it holds the keys, under the heading the keymap names. */
const LINKS_HELP: readonly HelpSection[] = [
  {
    name: "Links list",
    entries: [
      ["j k", "move"],
      ["enter l", "open the Link"],
      ["o y", "open or copy the Link's Item on GitHub"],
      ["h esc L q", "close the Links list"],
    ],
  },
];

/** Where the Links list stands: whether it is over the page, the Link its keys are on, and its first
 * drawn line. */
interface LinksTab {
  open: boolean;
  focus: number;
  top: number;
}

/** What the box reads of the page's cache: the Item a Link names — the title and the mark its two
 * rows draw — and the open PRs of its repository, which its three flag slots read. The overlay
 * builds it from the store; the box primitives read it as they draw and answer keys. */
interface LinksCache {
  item(repo: string, number: number): Item | null;
  openPRs(repo: string): readonly ListedPR[];
}

/** A Links overlay with nothing on it: the page opens it on the first Link it has. */
const createLinksTab = (): LinksTab => ({ open: false, focus: 0, top: 0 });

/** What the footer says while the list holds the page, and nothing while it does not. */
const linksFooter = (tab: LinksTab): string | null => (tab.open ? LINKS_KEYS : null);

/** Puts the list over the page, its keys on the first Link: says whether there was one to open. The
 * box it needs is the frame's to draw: a list that has no room for one closes on the next frame. */
function openLinks(tab: LinksTab, rows: readonly LinkRow[]): boolean {
  if (!rows.length) return false;
  tab.open = true;
  tab.focus = 0;
  tab.top = 0;
  return true;
}

/**
 * One drawn line of the Links list: a group's title, or one of the two rows a Link takes — the row
 * over it reads `second: false`, the row under it names the Link and how it reads from here.
 */
type LinkLine = { row: LinkRow; at: number; second: boolean };
type ListLine = { heading: string } | LinkLine;

/**
 * The Links list as a frame lays it out: the Item whose Links it lists, the box's rect, the pane
 * whose border it blanks — the keys go to the box, so the pane under it gives its border up — the
 * rows it lists in the order it lists them, the lines it draws of them, and what its border says of
 * them, its title and its count. The one answer both the draw and the screen's `coverPanes` read, so
 * a box no room lets draw never dims the pane behind it.
 */
export interface LinksBox {
  item: Item;
  box: Rect;
  over: Rect;
  rows: readonly LinkRow[];
  lines: ListLine[];
  label: string;
  count: string;
}

/**
 * The Item's Links list as its box stands over `pane`, under the header and the tabs: one Link takes
 * two rows — its title, then the row under it naming it and how it reads from here — under its
 * group's heading. The box is as wide as the widest of those rows, its heading or its own title,
 * never wider than the page leaves and never narrower than `LEAST_COLUMNS`: its left edge stays
 * where it is. Null with no Link to list, or no room for one whole Link — its two rows — so the page
 * draws no box at all.
 */
function linksBox(pane: Rect, bottom: number, rows: readonly LinkRow[], item: Item, cache: LinksCache): LinksBox | null {
  if (!rows.length) return null;
  const listed = ordered(rows);
  const lines = linesOf(listed);
  const label = `Links of ${item.repo}#${item.number}`;
  const count = `${listed.length} ${listed.length === 1 ? "Link" : "Links"}`;
  // What the box is as wide as, past its borders: each Link's title row and the row under it, a
  // group's heading, and its own title with the count at its right end, a space either side of each.
  const content = Math.max(
    widthOf(` ${label} `) + widthOf(count) + 4,
    ...GROUPS.map((group) => widthOf(group.title)),
    ...rows.flatMap((row) => [
      TITLE_COLUMN + widthOf(cache.item(row.repo, row.number)?.title ?? ""),
      TITLE_COLUMN + widthOf(`${row.repo}#${row.number}`) + widthOf(REF_SEPARATOR) + widthOf(relationOf(row, item)),
    ]),
  );
  const columns = Math.min(Math.max(content + 2, LEAST_COLUMNS), Math.max(0, pane.columns - 4));
  const box: Rect = { x: pane.x + 2, y: pane.y, columns, rows: Math.min(lines.length + 2, Math.max(0, bottom - pane.y)) };
  if (columns < LEAST_COLUMNS || box.rows < 4) return null;
  return { item, box, over: pane, rows: listed, lines, label, count };
}

/** Draws the Links list `boxed` laid out: the box's border with its title and count, and the lines it
 * holds, scrolled so the whole focused Link stays in it. */
function drawLinks(tab: LinksTab, frame: Frame, boxed: LinksBox, cache: LinksCache, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { item, box, over, rows, lines, label, count } = boxed;
  // The box takes the keys, so its border is the heavy square one, and the file names it by what its
  // title says it lists.
  log?.open("links", box, { bd: "s", t: label });
  // The border says what it lists on its left and how many Links it holds on its right.
  const inner = drawFloatingBox(frame, box, { title: label, note: count }, over);

  // The cache can shrink under the open list: the focus follows the Links that remain.
  const focus = Math.max(0, Math.min(tab.focus, rows.length - 1));
  tab.focus = focus;
  const at = Math.max(0, lines.findIndex((line) => "row" in line && line.at === focus && !line.second));
  // The list scrolls so the whole focused Link — both of its rows — stays in the box.
  tab.top = clampListTop({ top: tab.top, rows: inner.rows, total: lines.length }, at, 2);

  const shown = lines.slice(tab.top, tab.top + inner.rows);
  log?.at({ cur: at, sc: tab.top });
  for (const [offset, line] of shown.entries()) {
    const y = inner.y + offset;
    if ("heading" in line) {
      text(frame, inner.x, y, line.heading, styles.style(theme.heading), inner);
      log?.line(line.heading);
    } else drawLink(frame, inner, line, y, line.at === focus, item, cache, log);
  }
}

/** The PR a Link names, as its repository's cached listing carries it: the fields its three flag
 * slots read. A Link to an Issue, or to a PR only its own page holds, has none. */
const listedPR = (row: LinkRow, cache: LinksCache): ListedPR | null =>
  cache.openPRs(row.repo).find((pr) => pr.number === row.number) ?? null;

/**
 * One of a Link's two rows. The row over it carries the state of the Item it names when the cache
 * knows it, a PR's three flag slots, and the title; the row under it names the Link and how it
 * reads from here, its icon's column left blank. A focused Link paints both of its rows.
 */
function drawLink(frame: Frame, inner: Rect, line: LinkLine, y: number, focused: boolean, item: Item, cache: LinksCache, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { row, second } = line;
  const { focusBg, tone: ink } = palette();
  const known = cache.item(row.repo, row.number);
  const mark = drawn(known ? itemMark(known) : null);
  const tone = ink[mark?.tone ?? "muted"];
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
  if (focused) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), inner);
  if (second) {
    const x = text(frame, inner.x + TITLE_COLUMN, y, `${row.repo}#${row.number}`, paint({ fg: tone }), inner);
    const relationX = text(frame, x, y, REF_SEPARATOR, paint(theme.muted), inner);
    const room = Math.max(0, inner.x + inner.columns - relationX);
    const relation = relationOf(row, item);
    const said = truncate(relation, room);
    text(frame, relationX, y, said, paint(theme.muted), inner);
    const whole = `${row.repo}#${row.number}${REF_SEPARATOR}${relation}`;
    log?.line(`${row.repo}#${row.number}${REF_SEPARATOR}${said}`, said === relation ? undefined : whole);
    return;
  }
  text(frame, inner.x + ICON_COLUMN, y, mark?.glyph ?? "·", paint({ fg: tone }), inner);
  // Three slots every time, so every row leaves the same column for them and an empty one keeps
  // its width.
  const pr = listedPR(row, cache);
  if (pr) {
    for (const [i, flag] of flagSlots(pr).entries()) {
      if (flag) text(frame, inner.x + SLOTS_COLUMN + i * 2, y, flag.glyph, paint({ fg: ink[flag.tone] }), inner);
    }
  }
  // A Link whose title the cache does not hold yet draws none: the row under it still names it.
  const title = known?.title ?? "";
  const room = Math.max(0, inner.columns - TITLE_COLUMN);
  const words = truncate(title, room);
  text(frame, inner.x + TITLE_COLUMN, y, words, paint({}), inner);
  // The row as data: the Item the Link names, the Marks it wears and its title — never the glyphs, and
  // the whole title when the box's edge cut it. A Link whose Item no page has fetched yet has only its
  // number to say.
  log?.line(known === null ? [row.number] : [row.number, markCodes({ item: known, pr: listedPR(row, cache) }), words], words === title ? undefined : title);
}

/** The Link the list's keys are on, in the order the box draws it, so `o` and `y` act on the Link
 * the owner sees under the band. */
const focusedLink = (tab: LinksTab, rows: readonly LinkRow[]): LinkRow | null => ordered(rows)[tab.focus] ?? null;

/**
 * What `o` and `y` mean on the Links list: the Item the keys are on, opened on GitHub or copied. Its
 * URL is the store's when the cache holds the Item, and the fixed `…/issues/N` when it does not —
 * GitHub redirects that to the pull request a PR's number names — so the keys act on a Link whose
 * Item no page has ever fetched. False for any other key, and with no Link under the keys.
 */
function linkKey(tab: LinksTab, input: Key, rows: readonly LinkRow[], cache: LinksCache): PaneIntent | false {
  const plain = !input.ctrl && !input.alt && input.alone;
  if (!plain || (input.text !== "o" && input.text !== "y")) return false;
  const row = focusedLink(tab, rows);
  if (row === null) return false;
  const url = cache.item(row.repo, row.number)?.url ?? `https://github.com/${row.repo}/issues/${row.number}`;
  return input.text === "o" ? { kind: "open", url } : { kind: "copied", url };
}

/**
 * What a Links answer means to the page or the screen around the list: the Item a Link names goes on
 * top of the stack through that screen's own Item opener — so the breadcrumb shows it — `o` opens
 * the Item it names on GitHub and `y` copies it. The Item page and Home answer the list the same
 * way, and neither owns it: this is the one implementation.
 */
function answerLink(answer: PaneIntent, frame: Frame, open: (url: string) => void, item: ItemOpener): Intent | true {
  if (answer.kind === "scope") return true;
  if (answer.kind === "push") return { kind: "push", screen: item(answer.repo, answer.number) };
  if (answer.kind === "open") {
    open(answer.url);
    return true;
  }
  frame.copy(answer.url);
  return { kind: "copied", url: answer.url };
}

/**
 * The keys the Links list answers. It holds the page until it closes: the keys that would leave the
 * page close it instead — but `?`, which opens the help over any screen and any box, reaches the app
 * as it does everywhere else. `enter` and `l` say which Item the page puts on top of this one, and the
 * page does it, as it does the Diff's and the History's own answers.
 */
function keyLinks(tab: LinksTab, input: Key, rows: readonly LinkRow[]): boolean | PaneIntent {
  const plain = !input.ctrl && !input.alt;
  const links = ordered(rows);
  const last = links.length - 1;
  // The cache can shrink under the open list: the focus follows the Links that remain.
  tab.focus = Math.max(0, Math.min(tab.focus, last));
  // The list holds the page: the keys that would leave the page close the list instead.
  if (input.name === "escape" || (plain && (input.text === "h" || input.text === "L" || input.text === "q"))) {
    tab.open = false;
    return true;
  }
  if (input.name === "down" || (plain && input.text === "j")) {
    tab.focus = Math.max(0, Math.min(last, tab.focus + 1));
    return true;
  }
  if (input.name === "up" || (plain && input.text === "k")) {
    tab.focus = Math.max(0, tab.focus - 1);
    return true;
  }
  if (input.name === "enter" || (plain && input.text === "l")) {
    const row = links[tab.focus];
    if (row === undefined) return true;
    tab.open = false;
    // The Item the Link names goes on top of this one: the breadcrumb shows the stack.
    return { kind: "push", repo: row.repo, number: row.number };
  }
  return false;
}

/**
 * The Links list's groups, in the order the box draws them. A Link's kind is the side of it the
 * Item viewing it recorded, so a parent and a sub-issue are the one group.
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

/** What a list screen's Links list reads: the store it gets every Link and cache entry from, how a
 * Link is opened on GitHub, and the Item opener the screen pushes with. */
export interface LinksOverlayDeps {
  /** The store the list reads: every Link of `item`, its own and the ones that point at it, the Item
   * each Link names, and the open PRs of its repository. */
  store: Pick<Store, "incomingLinks" | "itemSummary" | "getRepo">;
  /** Opens a URL in the browser, for `o` and `y` on a Link. */
  open: (url: string) => void;
  /** The screen's own Item opener, for the Item a Link names: it goes on that screen's stack. */
  item: ItemOpener;
}

/**
 * The Links list `L` opens over a screen that lists Items, drawn over its Preview pane. Home and the
 * Repository view each keep one, so the key, the box, its footer and what happens to the Item a Link
 * names read the same on both. The list holds the screen while it stands over the Item it was opened
 * on: it closes as soon as the keys move off that Item, or the pane loses the room for its box.
 */
export interface LinksOverlay {
  /** Whether the list holds the screen now, which takes the keys. */
  isOpen(): boolean;
  /** Opens the list on `item`: false, opening nothing, for an Item with no Links. */
  open(item: Item): boolean;
  /** How many rows the list draws for `item`, as the page's count names it. */
  count(item: Item): number;
  /** Closes a list the keys have left, before they reach it: a screen asks this as it reads a key,
   * and the box asks it again as it draws. */
  sync(stop: Item | null): void;
  /** The box the list draws over `pane`, closed and null where that leaves no room for one. It says
   * the panes under the box are covered, so it is asked before they draw. */
  box(frame: Frame, pane: Rect, stop: Item | null): LinksBox | null;
  /** Draws the box, after the panes it stands over have drawn, recording its rows when a log is
   * given. */
  draw(frame: Frame, boxed: LinksBox | null, log?: PaneSink): void;
  /** One key while the list holds the screen. */
  key(input: Key, frame: Frame, item: Item): boolean | Intent;
  /** What the footer says while the list holds the screen, and nothing while it does not. */
  footer(): string | null;
  /** The `?` section the list adds while it holds the screen, and nothing while it does not. */
  help(): readonly HelpSection[];
}

export function createLinksOverlay(deps: LinksOverlayDeps): LinksOverlay {
  const tab = createLinksTab();
  /** Every Link of `item`: its own, and the ones that point at it. */
  const rowsOf = (item: Item): readonly LinkRow[] => linkRows(item, deps.store.incomingLinks(item.repo, item.number));
  /** What the box reads of the store: the Item each Link names, and its repository's open PRs. */
  const cache: LinksCache = {
    item: (repo, number) => deps.store.itemSummary(repo, number),
    openPRs: (repo) => deps.store.getRepo(repo)?.value.openPRs ?? [],
  };
  /** The Item the list was opened on: a refresh can move the keys to another row, or take this one off
   * the screen, and the list it holds belongs to that Item and no other. */
  let openedOn: Item | null = null;
  const standsOn = (stop: Item | null): boolean =>
    tab.open && openedOn !== null && stop !== null && stop.repo === openedOn.repo && stop.number === openedOn.number;
  const close = (): void => {
    tab.open = false;
    openedOn = null;
  };
  return {
    isOpen: () => tab.open,
    open(item) {
      if (!openLinks(tab, rowsOf(item))) return false;
      openedOn = item;
      return true;
    },
    count: (item) => rowsOf(item).length,
    sync(stop) {
      if (tab.open && !standsOn(stop)) close();
    },
    box(frame, pane, stop) {
      if (tab.open && !standsOn(stop)) close();
      const item = standsOn(stop) ? stop : null;
      if (item === null) return null;
      // The box stands inside the pane's border, and no taller than the pane's foot.
      const inside = inset(pane, 1);
      const boxed = linksBox(inside, inside.y + inside.rows, rowsOf(item), item, cache);
      if (boxed === null) {
        close();
        return null;
      }
      coverPanes(frame);
      return boxed;
    },
    draw(frame, boxed, log) {
      if (boxed) drawLinks(tab, frame, boxed, cache, log);
    },
    key(input, frame, item) {
      const rows = rowsOf(item);
      const answer = keyLinks(tab, input, rows);
      if (typeof answer === "object") return answerLink(answer, frame, deps.open, deps.item);
      if (answer) return true;
      const link = linkKey(tab, input, rows, cache);
      return link === false ? false : answerLink(link, frame, deps.open, deps.item);
    },
    footer: () => linksFooter(tab),
    help: () => (tab.open ? LINKS_HELP : []),
  };
}
