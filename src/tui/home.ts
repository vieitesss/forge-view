// Home in the terminal: the owner's In-flight PRs and Pinned Issues, two rows each, grouped by
// repository, with the focused Item's Preview beside the list. src/home.ts decides what Home
// holds — which Items, in which order, and how old they are; this module draws that and owns what
// the keys do to what is drawn.

import { createMarkdown, drawBox, drawLines, split, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import type { Item, ListedPR } from "../github/index.ts";
import { NOTHING, NO_REPOSITORIES, ago, homeSection } from "../home.ts";
import type { Poller, PollerStatus } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import { TONE, flagSlots, itemMark, type Mark } from "./icons.ts";

/** How long the popup that `y` raises stays on screen. */
export const COPIED_MS = 2000;

/** The background across the focused Item's two rows: the website's light accent tint, beside
 * the website's colours the icons are drawn in. */
export const FOCUS_BG = "#ddf4ff";

/** Under this many columns the Preview hides and the list takes the screen (ADR 0006). */
export const PREVIEW_MIN_COLUMNS = 100;

/** How many rows of the Preview one `D` or `U` moves through: half of what shows, at least one. */
const pageOf = (rows: number): number => Math.max(1, Math.floor(rows / 2));

/** How many Items `d` and `u` move through: half of the list's rows, and an Item is two rows. */
const pageOfItems = (rows: number): number => Math.max(1, Math.floor(rows / 4));

/** The warning's suffix: the sentence is the footer until the first key, and this says so. */
const WARNING_DISMISSES = " · any key dismisses";

/** What the footer says the keys do; `?` says the same in full sentences. */
const KEYS_LINE = "j k move · d u page · g g G ends · J K preview · p unpin · o open · y yank · R reload · ? keys · q quit";

/** The keys, and what each does on Home. */
const HELP: ReadonlyArray<readonly [string, string]> = [
  ["j k, ↑ ↓", "move between Items"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first Item / last Item"],
  ["J K, D U", "scroll the Preview"],
  ["p", "unpin the Pinned Issue"],
  ["o", "open on GitHub"],
  ["y", "copy the link"],
  ["R", "reload every repository"],
  ["? esc", "close these keys"],
  ["q ctrl-c", "quit"],
];

/** What Home holds for one draw: the rows top to bottom, the Items the keys move between, and
 * what the corner and the keys need to know about them. */
interface Model {
  rows: HomeRow[];
  items: Array<Extract<HomeRow, { kind: "item" }>>;
  /** When the oldest repository listing on screen was fetched; null when none is on screen. */
  oldest: Date | null;
  /** Tracked Repositories the store has never fetched: the screen asks for them once. */
  awaiting: string[];
  /** The Tracked Repositories on screen, in Allowlist order: what `R` reloads. */
  shown: string[];
  /** How many repositories the Allowlist holds: with none, the corner has nothing to age. */
  tracked: number;
}

type HomeRow =
  | { kind: "header"; name: string }
  | { kind: "item"; item: Item; pr: ListedPR | null; pinned: boolean }
  | { kind: "loading" }
  | { kind: "error"; error: string }
  | { kind: "empty"; message: string };

export interface HomeDeps {
  store: Store;
  poller: Pick<Poller, "status" | "refreshRepo">;
  clock: Clock;
  /** Opens an Item on GitHub; injected so a test never opens a browser. */
  open: (url: string) => void;
  /** Ends the app. */
  quit: () => void;
  /** Asks for another frame once work a key started has landed. */
  redraw: () => void;
  /** The sentence a second front end on this store earned, until the first key dismisses it. */
  warning?: string | null;
}

export interface HomeScreen {
  /** Draws the whole screen from the store as it stands now. */
  draw(frame: Frame): void;
  /** Applies one key; true when it did something. */
  key(key: Key, frame: Frame): boolean;
}

export function homeScreen(deps: HomeDeps): HomeScreen {
  const state = {
    /** The Item the keys are on, as an index into the screen's Items, in the list's order. */
    focus: 0,
    /** The first line of the list on screen, in lines from the top of the list. */
    listTop: 0,
    /** The Preview's first Markdown line. */
    previewTop: 0,
    /** How far the Preview can scroll: what the last draw found below its box. */
    previewMax: 0,
    /** How many rows of the Preview one `D` or `U` moves through: half of what shows. */
    previewPage: 5,
    /** How many Items `d`/`u` move through: half a page, as the last draw found it. */
    page: 5,
    help: false,
    /** The sentence a second front end earned, until the first key. */
    warning: deps.warning ?? null,
    reloading: false,
    /** What `y` last copied, and until when the popup says so. */
    copied: null as { url: string; until: number } | null,
    /** A `g` that a second `g` makes `gg`. */
    halfG: false,
    markdown: null as ReturnType<typeof createMarkdown> | null,
  };
  /** The repositories already asked for: one the store has never fetched is asked for once. */
  const asked = new Set<string>();

  /** Every row Home draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const rows: HomeRow[] = [];
    const items: Model["items"] = [];
    const awaiting: string[] = [];
    const showing: string[] = [];
    let oldest: Date | null = null;
    const status = deps.poller.status();
    const tracked = deps.store.trackedRepositories();
    for (const repo of tracked) {
      const cached = deps.store.getRepo(repo);
      const error = status.repos.find((each) => each.repo === repo)?.lastError ?? null;
      // A repository nothing has fetched yet has nothing to group: it says it is loading instead.
      if (!cached) {
        awaiting.push(repo);
        showing.push(repo);
        rows.push({ kind: "loading" });
        continue;
      }
      const section = homeSection(deps.store, repo, error);
      if (!section) continue;
      // The corner ages what the screen shows: a repository with nothing to group is not on it.
      if (cached && (oldest === null || cached.fetchedAt.getTime() < oldest.getTime())) oldest = cached.fetchedAt;
      showing.push(repo);
      rows.push({ kind: "header", name: section.name });
      for (const pr of section.inFlight) {
        const row: Model["items"][number] = { kind: "item", item: pr, pr, pinned: false };
        rows.push(row);
        items.push(row);
      }
      for (const issue of section.pins) {
        const row: Model["items"][number] = { kind: "item", item: issue, pr: null, pinned: true };
        rows.push(row);
        items.push(row);
      }
      if (section.error) rows.push({ kind: "error", error: section.error });
    }
    if (!tracked.length) rows.push({ kind: "empty", message: NO_REPOSITORIES });
    else if (!rows.length) rows.push({ kind: "empty", message: NOTHING });
    return { rows, items, oldest, awaiting, shown: showing, tracked: tracked.length };
  }

  /** Asks the poller for every repository on screen that nothing has fetched yet. */
  function fetchMissing(awaiting: readonly string[]): void {
    for (const repo of awaiting) {
      if (asked.has(repo)) continue;
      asked.add(repo);
      // refreshRepo never rejects: a failure lands on the repository's row as its error.
      void deps.poller.refreshRepo(repo).then(() => deps.redraw());
    }
  }

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  function lines(frame: Frame, source: string, columns: number): ReturnType<ReturnType<typeof createMarkdown>["lines"]> {
    state.markdown ??= createMarkdown(frame.styles, frame.theme);
    return state.markdown.lines(source, columns);
  }

  /** Whether a line drawn for the list falls inside the list's box. */
  const inside = (list: Rect, y: number): boolean => y >= list.y && y < list.y + list.rows;

  function draw(frame: Frame): void {
    const { rect, styles, theme } = frame;
    const now = deps.clock();
    const model = modelOf();
    fetchMissing(model.awaiting);

    const [top, body, rule, foot] = split(rect, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
    const muted = styles.style(theme.muted);

    // The breadcrumb, and how old what it names is.
    text(frame, top.x, top.y, "Home", styles.style({ bold: true }), top);
    if (model.tracked) {
      const corner = cornerText(deps.poller.status(), model.oldest, state.reloading, now);
      text(frame, Math.max(top.x, top.x + top.columns - widthOf(corner)), top.y, corner, muted, top);
    }

    const side = body.columns >= PREVIEW_MIN_COLUMNS ? (split(body, "columns", [-55, -45]) as [Rect, Rect]) : null;
    const list = side ? side[0] : body;
    const preview = side ? side[1] : null;

    state.focus = Math.min(Math.max(0, state.focus), Math.max(0, model.items.length - 1));
    state.page = pageOfItems(list.rows);

    // Where the focused Item sits in the list, in lines from its top, so the list can scroll to it.
    const heightOf = (row: HomeRow): number => (row.kind === "item" ? 2 : 1);
    const total = model.rows.reduce((sum, row) => sum + heightOf(row), 0);
    let focusedAt = 0;
    let at = 0;
    let seen = -1;
    for (const row of model.rows) {
      if (row.kind === "item" && ++seen === state.focus) focusedAt = at;
      at += heightOf(row);
    }
    if (focusedAt < state.listTop) state.listTop = focusedAt;
    if (focusedAt + 2 > state.listTop + list.rows) state.listTop = focusedAt + 2 - list.rows;
    state.listTop = Math.max(0, Math.min(state.listTop, Math.max(0, total - list.rows)));

    // One column for every PR's flags: past the widest author and age, yet inside the list.
    const widest = Math.max(0, ...model.rows.map((row) => (row.kind === "item" && row.pr ? widthOf(metaOf(row.item, now)) : 0)));
    const flagsX = Math.min(list.x + 4 + widest + 2, list.x + list.columns - FLAGS_COLUMNS);

    at = 0;
    seen = -1;
    for (const row of model.rows) {
      const height = heightOf(row);
      const y = list.y + at - state.listTop;
      if (row.kind === "item") {
        seen += 1;
        drawItem(frame, list, row, y, seen === state.focus, now, flagsX);
      } else if (row.kind === "header") {
        if (inside(list, y)) drawHeader(frame, list, row.name, y);
      } else if (row.kind === "loading") {
        if (inside(list, y)) text(frame, list.x + 2, y, "loading…", muted, list);
      } else if (row.kind === "error") {
        if (inside(list, y)) {
          text(frame, list.x + 4, y, `could not refresh: ${row.error}`, styles.style({ fg: TONE.bad }), list);
        }
      } else {
        wrap(row.message, list.columns).forEach((line, i) => {
          if (inside(list, y + i)) text(frame, list.x, y + i, line, muted, list);
        });
      }
      at += height;
    }

    if (preview) state.previewMax = drawPreview(frame, preview, model.items[state.focus] ?? null, now, lines);

    text(frame, rule.x, rule.y, "─".repeat(Math.max(0, rule.columns)), muted, rule);
    // The warning owns the footer until the first key, so it says which key that is.
    const footer = state.warning ? `${state.warning}${WARNING_DISMISSES}` : KEYS_LINE;
    const tone = state.warning ? styles.style({ fg: TONE.wait }) : muted;
    text(frame, foot.x, foot.y, truncate(footer, foot.columns), tone, foot);

    if (state.copied && now >= state.copied.until) state.copied = null;
    if (state.copied) drawCopied(frame, body, state.copied.url);
    if (state.help) drawHelp(frame);
  }

  /** A box over what is already drawn: its border, and nothing of what was under it inside. */
  function overlay(frame: Frame, box: Rect, options: Parameters<typeof drawBox>[2]): Rect {
    const inner = drawBox(frame.cells, box, options);
    for (let y = inner.y; y < inner.y + inner.rows; y++) text(frame, inner.x, y, " ".repeat(inner.columns), 0, inner);
    return inner;
  }

  /** The popup `y` raises: a small box at the bottom right of the screen's body. */
  function drawCopied(frame: Frame, body: Rect, url: string): void {
    const { styles, theme } = frame;
    const columns = Math.min(widthOf(`Copied ${url}`) + 4, body.columns);
    if (columns < 6 || body.rows < 3) return;
    const box: Rect = { x: body.x + body.columns - columns, y: body.y + body.rows - 3, columns, rows: 3 };
    const inner = overlay(frame, box, { style: styles.style(theme.border) });
    text(frame, inner.x + 1, inner.y, truncate(`Copied ${url}`, inner.columns - 2), styles.style({ fg: TONE.ok }), inner);
  }

  /** One Item's two rows, on `FOCUS_BG` when focused: its state icon, its number and title; then its author, its
   * age and, for a PR, its review, checks and Copilot flags in their fixed slots from `flagsX`. */
  function drawItem(frame: Frame, list: Rect, row: Extract<HomeRow, { kind: "item" }>, y: number, focused: boolean, now: number, flagsX: number): void {
    const { styles, theme } = frame;
    const { item, pr } = row;
    const mark = itemMark(item);
    // Every style takes the focus background, so the band runs unbroken under the text.
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: FOCUS_BG } : input);
    const muted = paint(theme.muted);
    const ink = paint({ fg: TONE[mark.tone] });
    if (focused) {
      for (const band of [y, y + 1]) if (inside(list, band)) text(frame, list.x, band, " ".repeat(list.columns), paint({}), list);
    }
    if (inside(list, y)) {
      text(frame, list.x + 2, y, mark.glyph, ink, list);
      const number = `#${item.number}`;
      text(frame, list.x + 4, y, number, muted, list);
      const titleX = list.x + 4 + widthOf(number) + 1;
      text(frame, titleX, y, truncate(item.title, Math.max(0, list.x + list.columns - titleX)), paint({ bold: focused }), list);
    }
    if (!inside(list, y + 1)) return;
    const metaColumns = pr ? flagsX - 2 - (list.x + 4) : list.columns - 4;
    text(frame, list.x + 4, y + 1, truncate(metaOf(item, now), Math.max(0, metaColumns)), muted, list);
    if (!pr) return;
    // Three slots every time, so the flags line up from row to row.
    let slot = flagsX;
    for (const flag of flagSlots(pr)) {
      if (flag) text(frame, slot, y + 1, flag.glyph, paint({ fg: TONE[flag.tone] }), list);
      slot += 2;
    }
  }

  /** A repository's name, and the rule that runs from it to the right edge. */
  function drawHeader(frame: Frame, list: Rect, name: string, y: number): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    const nameWidth = text(frame, list.x, y, name, styles.style({ ...theme.heading }), list);
    const left = list.columns - nameWidth - 1;
    if (left > 0) text(frame, list.x + nameWidth + 1, y, "─".repeat(left), muted, list);
  }

  /** The focused Item's Preview: its state, its ref, its title, who and when, its flags in words,
   * and its body from `state.previewTop`. Returns how far the body can scroll. */
  function drawPreview(frame: Frame, rect: Rect, subject: Extract<HomeRow, { kind: "item" }> | null, now: number, lay: typeof lines): number {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    const inner = drawBox(frame.cells, rect, {
      style: styles.style(theme.border),
      title: " Preview ",
      titleStyle: styles.style(theme.muted),
    });
    if (inner.columns < 4 || inner.rows < 1 || !subject) return 0;
    const { item, pr } = subject;
    const mark = itemMark(item);
    const ink = styles.style({ fg: TONE[mark.tone] });

    let y = inner.y;
    text(frame, inner.x, y, mark.glyph, ink, inner);
    text(frame, inner.x + 2, y, mark.word, styles.style({ fg: TONE[mark.tone], bold: true }), inner);
    if (inner.columns > 12) text(frame, inner.x + 10, y, `${item.repo}#${item.number}`, muted, inner);

    // The title, then who opened it and when: one line after another, no gaps.
    y += 1;
    for (const line of wrap(item.title, inner.columns)) {
      if (y >= inner.y + inner.rows) return 0;
      text(frame, inner.x, y, line, styles.style({ bold: true }), inner);
      y += 1;
    }
    if (y < inner.y + inner.rows) {
      text(frame, inner.x, y, truncate(`${item.author ?? "ghost"} · updated ${ago(item.updatedAt, now)}`, inner.columns), muted, inner);
      y += 1;
    }

    // The flags, in words: the same three the row draws as glyphs, and the same order. The Link
    // count follows them, as the glossary says a Preview carries it.
    const flags = pr ? flagSlots(pr).filter((flag): flag is Mark => flag !== null) : [];
    // An Item's Links are its own and the ones pointing at it: a Pinned Issue a PR closes has a
    // Link count and nothing else on this row.
    const links = deps.store.incomingLinks(item.repo, item.number).length + item.links.length;
    if ((flags.length || links) && y < inner.y + inner.rows) {
      let x = inner.x;
      for (const flag of flags) {
        const flagWidth = 2 + widthOf(flag.word);
        if (x + flagWidth > inner.x + inner.columns) break;
        text(frame, x, y, flag.glyph, styles.style({ fg: TONE[flag.tone] }), inner);
        text(frame, x + 2, y, flag.word, styles.style({ fg: TONE[flag.tone] }), inner);
        x += flagWidth + 3;
      }
      if (links) {
        const label = `${links} ${links === 1 ? "Link" : "Links"}`;
        if (x + widthOf(label) <= inner.x + inner.columns) text(frame, x, y, label, muted, inner);
      }
      y += 1;
    }
    // One blank line between the header and the body.
    y += 1;

    const body: Rect = { x: inner.x, y, columns: inner.columns, rows: Math.max(0, inner.y + inner.rows - y) };
    state.previewPage = pageOf(body.rows);
    const source = item.body.trim();
    const rows = source ? lay(frame, source, inner.columns) : [];
    const max = Math.max(0, rows.length - body.rows);
    if (state.previewTop > max) state.previewTop = max;
    drawLines(frame, body, rows, state.previewTop);

    // Where the scroll stands, centred: the body's lines above it on the blank row over the body,
    // between dashed rules so it reads apart from the header and the body; the ones below it in
    // the box's bottom border.
    const count = (n: number): string => `${n} more ${n === 1 ? "line" : "lines"}`;
    const centre = (x: number, columns: number, words: string): number => x + Math.max(0, Math.floor((columns - widthOf(words)) / 2));
    const above = state.previewTop;
    const below = Math.max(0, rows.length - state.previewTop - body.rows);
    if (above && y - 1 > inner.y) {
      const words = ` ↑ ${count(above)} `;
      text(frame, inner.x, y - 1, "╌".repeat(inner.columns), muted, inner);
      text(frame, centre(inner.x, inner.columns, words), y - 1, truncate(words, inner.columns), muted, inner);
    }
    if (below && body.rows) {
      const words = ` ↓ ${count(below)} `;
      text(frame, centre(rect.x + 1, rect.columns - 2, words), rect.y + rect.rows - 1, truncate(words, rect.columns - 2), muted, rect);
    }
    return max;
  }

  /** The keys as a box over the screen: `?` opens it, `?` or `escape` closes it. */
  function drawHelp(frame: Frame): void {
    const { rect, styles, theme } = frame;
    const columns = Math.min(54, rect.columns);
    const rows = Math.min(HELP.length + 2, rect.rows);
    const box: Rect = {
      x: rect.x + Math.max(0, Math.floor((rect.columns - columns) / 2)),
      y: rect.y + Math.max(0, Math.floor((rect.rows - rows) / 2)),
      columns,
      rows,
    };
    const inner = overlay(frame, box, {
      style: styles.style(theme.border),
      title: " keys ",
      titleStyle: styles.style(theme.primary),
    });
    const keys = 21;
    HELP.slice(0, inner.rows).forEach(([shortcut, meaning], i) => {
      text(frame, inner.x, inner.y + i, truncate(shortcut, keys - 1).padEnd(keys), styles.style({ bold: true }), inner);
      text(frame, inner.x + keys, inner.y + i, truncate(meaning, Math.max(0, inner.columns - keys)), styles.style(theme.muted), inner);
    });
  }

  /** Reloads the repositories on screen now, saying so in the corner until they all land. */
  async function reload(repos: readonly string[]): Promise<void> {
    state.reloading = true;
    deps.redraw();
    await Promise.all(repos.map((repo) => deps.poller.refreshRepo(repo)));
    state.reloading = false;
    deps.redraw();
  }

  function key(input: Key, frame: Frame): boolean {
    // The first key after a second front end's warning only dismisses the warning.
    if (state.warning) {
      state.warning = null;
      return true;
    }
    if (state.help) {
      if (input.name === "escape" || input.text === "?") state.help = false;
      return true;
    }

    const model = modelOf();
    const last = model.items.length - 1;
    const focused = model.items[Math.min(state.focus, last)];
    const plain = !input.ctrl && !input.alt;
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const alone = input.alone;
    const move = (to: number): true => {
      state.focus = Math.max(0, Math.min(last, to));
      state.halfG = false;
      // Another Item's Preview starts at its own top.
      state.previewTop = 0;
      return true;
    };
    // A held `g` waits for its second, and anything else forgets it.
    if (!(plain && input.text === "g")) state.halfG = false;

    if (input.ctrl && input.text === "c") {
      deps.quit();
      return true;
    }
    if (alone && input.text === "q" && plain) {
      deps.quit();
      return true;
    }
    if (input.name === "down" || (plain && input.text === "j")) return move(state.focus + 1);
    if (input.name === "up" || (plain && input.text === "k")) return move(state.focus - 1);
    if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return move(state.focus + state.page);
    if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return move(state.focus - state.page);
    if (plain && input.text === "G") return move(last);
    if (plain && input.text === "g") {
      if (!state.halfG) {
        state.halfG = true;
        return true;
      }
      return move(0);
    }
    if (plain && input.text === "J") {
      state.previewTop = Math.min(state.previewMax, state.previewTop + 1);
      return true;
    }
    if (plain && input.text === "K") {
      state.previewTop = Math.max(0, state.previewTop - 1);
      return true;
    }
    if (plain && input.text === "D") {
      state.previewTop = Math.min(state.previewMax, state.previewTop + state.previewPage);
      return true;
    }
    if (plain && input.text === "U") {
      state.previewTop = Math.max(0, state.previewTop - state.previewPage);
      return true;
    }
    if (plain && input.text === "p" && alone) {
      if (!focused?.pinned || !deps.store.unpin(focused.item.repo, focused.item.number)) return false;
      // The Item is gone, so the focus is on another one now: its Preview starts at its own top.
      move(state.focus);
      deps.redraw();
      return true;
    }
    if (plain && input.text === "o" && alone) {
      if (!focused) return false;
      deps.open(focused.item.url);
      return true;
    }
    if (plain && input.text === "y" && alone) {
      if (!focused) return false;
      frame.copy(focused.item.url);
      state.copied = { url: focused.item.url, until: deps.clock() + COPIED_MS };
      // Clear the popup when its time is up, not on the next clock redraw.
      setTimeout(deps.redraw, COPIED_MS);
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void reload(model.shown);
      return true;
    }
    if (plain && input.text === "?") {
      state.help = true;
      return true;
    }
    return false;
  }

  return { draw, key };
}

/**
 * The corner's words about the data on screen: why it is being fetched, or how old it is. The rate
 * limit comes first because it is the reason nothing newer will arrive for a while.
 */
export function cornerText(status: PollerStatus, oldest: Date | null, reloading: boolean, now: number): string {
  if (status.backedOffUntil) {
    const at = status.backedOffUntil;
    return `GitHub rate limit: resumes ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
  if (reloading) return "reloading…";
  if (oldest === null) return "loading…";
  return `updated ${ageText(now - oldest.getTime())}`;
}

/** Milliseconds as the corner says them: seconds up close, so a reload shows as it lands. */
export function ageText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** The columns a PR's three flag slots take: a glyph and a space each. */
const FLAGS_COLUMNS = 6;

/** An Item's second row before its flags: who opened it and how long since it changed. */
function metaOf(item: { author?: string | null; updatedAt: string }, now: number): string {
  return `${item.author ?? "ghost"} · ${ago(item.updatedAt, now)}`;
}
