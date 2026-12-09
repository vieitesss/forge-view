// Home in the terminal: the owner's In-flight PRs and Pinned Issues, two rows each, grouped by
// repository, with the focused Item's Preview beside the list. src/home.ts decides what Home
// holds — which Items, in which order, and how old they are; this module draws that and owns what
// the keys do to what is drawn. The chrome, the Item rows and the Preview are every screen's, and
// live in chrome.ts, item-list.ts and preview.ts; the app keeps the keys every screen answers.

import { createMarkdown, split, text, truncate, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { Item, ListedPR } from "../github/index.ts";
import { NOTHING, NO_REPOSITORIES, homeSection } from "../home.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import { COPIED_MS, cornerText, drawCopied } from "./chrome.ts";
import { TONE } from "./icons.ts";
import { drawItem, flagsColumn, inside } from "./item-list.ts";
import { PREVIEW_MIN_COLUMNS, drawPreview, type Lay, type PreviewView } from "./preview.ts";
import type { HelpEntry, Screen } from "./screen.ts";

/** How many Items `d` and `u` move through: half of the list's rows, and an Item is two rows. */
const pageOfItems = (rows: number): number => Math.max(1, Math.floor(rows / 4));

/** What the footer says the keys do; the app adds the ones every screen answers. `?` says the same
 * in full sentences. */
const KEYS_LINE = "j k move · d u page · g g G ends · J K preview · p unpin · o open · y yank · R reload";

/** The keys, and what each does on Home. The ones every screen answers are the app's. */
const HELP: readonly HelpEntry[] = [
  ["j k, ↑ ↓", "move between Items"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first Item / last Item"],
  ["J K, D U", "scroll the Preview"],
  ["p", "unpin the Pinned Issue"],
  ["o", "open on GitHub"],
  ["y", "copy the link"],
  ["R", "reload every repository"],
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
  /** Asks for another frame once work a key started has landed. */
  redraw: () => void;
}

export function homeScreen(deps: HomeDeps): Screen {
  const state = {
    /** The Item the keys are on, as an index into the screen's Items, in the list's order. */
    focus: 0,
    /** The first line of the list on screen, in lines from the top of the list. */
    listTop: 0,
    /** Where the Preview is scrolled, and how far it can go. */
    preview: { top: 0, max: 0, page: 5 } as PreviewView,
    /** How many Items `d`/`u` move through: half a page, as the last draw found it. */
    page: 5,
    /** Whether `R`'s reload is in flight: the corner says so until every repository lands. */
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
  const lines: Lay = (frame, source, columns) => {
    state.markdown ??= createMarkdown(frame.styles, frame.theme);
    return state.markdown.lines(source, columns);
  };

  /** Draws Home's body and says how old the data the corner ages is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    const model = modelOf();
    fetchMissing(model.awaiting);

    const muted = styles.style(theme.muted);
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
    const flagsX = flagsColumn(list, model.items, now);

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

    if (preview) {
      const focused = model.items[state.focus];
      // An Item's Links are its own and the ones pointing at it.
      const links = focused ? deps.store.incomingLinks(focused.item.repo, focused.item.number).length + focused.item.links.length : 0;
      drawPreview(frame, preview, focused ? { item: focused.item, pr: focused.pr, links } : null, now, lines, state.preview);
    }

    if (state.copied && now >= state.copied.until) state.copied = null;
    if (state.copied) drawCopied(frame, body, state.copied.url);

    // A repository with nothing to group is not on the screen, so the corner has nothing to age.
    return model.tracked ? cornerText(deps.poller.status(), model.oldest, state.reloading, now) : null;
  }

  /** A repository's name, and the rule that runs from it to the right edge. */
  function drawHeader(frame: Frame, list: Rect, name: string, y: number): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    const nameWidth = text(frame, list.x, y, name, styles.style({ ...theme.heading }), list);
    const left = list.columns - nameWidth - 1;
    if (left > 0) text(frame, list.x + nameWidth + 1, y, "─".repeat(left), muted, list);
  }

  /** Reloads the repositories on screen now, saying so in the corner until they all land. */
  async function reload(repos: readonly string[]): Promise<void> {
    state.reloading = true;
    deps.redraw();
    await Promise.all(repos.map((repo) => deps.poller.refreshRepo(repo)));
    state.reloading = false;
    deps.redraw();
  }

  /** Applies Home's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean {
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
      state.preview.top = 0;
      return true;
    };
    // A held `g` waits for its second, and anything else forgets it.
    if (!(plain && input.text === "g")) state.halfG = false;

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
      state.preview.top = Math.min(state.preview.max, state.preview.top + 1);
      return true;
    }
    if (plain && input.text === "K") {
      state.preview.top = Math.max(0, state.preview.top - 1);
      return true;
    }
    if (plain && input.text === "D") {
      state.preview.top = Math.min(state.preview.max, state.preview.top + state.preview.page);
      return true;
    }
    if (plain && input.text === "U") {
      state.preview.top = Math.max(0, state.preview.top - state.preview.page);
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
      // The tick that redraws for the corner's age retires the popup at `until`: no timer of its own.
      state.copied = { url: focused.item.url, until: deps.clock() + COPIED_MS };
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void reload(model.shown);
      return true;
    }
    return false;
  }

  return {
    breadcrumb: () => ["Home"],
    draw,
    key,
    hints: () => KEYS_LINE,
    help: () => HELP,
  };
}
