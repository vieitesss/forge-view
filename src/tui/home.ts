// Home in the terminal: the owner's In-flight PRs and Pinned Issues, two rows each, grouped by
// repository, with the focused Item's Preview beside the list. src/home.ts decides what Home
// holds — which Items, in which order, and how old they are; this module draws that and owns what
// the keys do to what is drawn. The chrome, the Item rows and the Preview are every screen's, and
// live in chrome.ts, item-list.ts and preview.ts; the app keeps the keys every screen answers.

import { createMarkdown, split, text, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import type { Item, ListedPR } from "../github/index.ts";
import { NOTHING, NO_REPOSITORIES, homeSection } from "../home.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import { cornerText } from "./chrome.ts";
import { TONE } from "./icons.ts";
import { drawItem, flagsColumn, inside, FOCUS_BG } from "./item-list.ts";
import { pageOf } from "./page.ts";
import { PREVIEW_MIN_COLUMNS, drawPreview, type Lay, type PreviewView } from "./preview.ts";
import { repoScreen } from "./repo-view.ts";
import type { HelpEntry, Intent, Screen } from "./screen.ts";

/** What the footer says the keys do; the app adds the ones every screen answers. `?` says the same
 * in full sentences. These are the sketch's words: the common keys, and nothing else. */
const KEYS_LINE = "j/k move · enter open · J/K scroll preview · p pin/unpin · r repository · / search";

/** The keys, and what each does on Home. The ones every screen answers are the app's. */
const HELP: readonly HelpEntry[] = [
  ["j k, ↑ ↓", "move between Items"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first Item / last Item"],
  ["enter l", "open the header's repository"],
  ["r", "open the Item's repository"],
  ["J K, D U", "scroll the Preview"],
  ["p", "unpin the Pinned Issue"],
  ["o", "open on GitHub"],
  ["y", "copy the link"],
  ["R", "reload every repository"],
];

/** What Home holds for one draw: the rows top to bottom, the rows the keys stop on, and what the
 * corner and the keys need to know about them. */
interface Model {
  rows: HomeRow[];
  /** The rows the keys stop on, top to bottom: each repository's header and its Items. */
  stops: Array<Extract<HomeRow, { kind: "header" | "item" }>>;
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
  /** A repository's group header: `repo` is the Allowlist's spelling, `name` GitHub's. */
  | { kind: "header"; repo: string; name: string }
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
    /** The row the keys are on, as an index into the screen's stops; null until the first draw
     * puts them on the first Item, so Home looks as it did before a header was focusable. */
    focus: null as number | null,
    /** The first line of the list on screen, in lines from the top of the list. */
    listTop: 0,
    /** Where the Preview is scrolled, and how far it can go. */
    preview: { top: 0, max: 0, page: 5 } as PreviewView,
    /** How many Items `d`/`u` move through: half a page, as the last draw found it. */
    page: 5,
    /** Whether `R`'s reload is in flight: the corner says so until every repository lands. */
    reloading: false,
    /** A `g` that a second `g` makes `gg`. */
    halfG: false,
    markdown: null as ReturnType<typeof createMarkdown> | null,
  };
  /** The repositories already asked for: one the store has never fetched is asked for once. */
  const asked = new Set<string>();

  /** Every row Home draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const rows: HomeRow[] = [];
    const stops: Model["stops"] = [];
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
      const header: Model["stops"][number] = { kind: "header", repo, name: section.name };
      rows.push(header);
      stops.push(header);
      for (const pr of section.inFlight) {
        const row: Model["items"][number] = { kind: "item", item: pr, pr, pinned: false };
        rows.push(row);
        stops.push(row);
        items.push(row);
      }
      for (const issue of section.pins) {
        const row: Model["items"][number] = { kind: "item", item: issue, pr: null, pinned: true };
        rows.push(row);
        stops.push(row);
        items.push(row);
      }
      if (section.error) rows.push({ kind: "error", error: section.error });
    }
    if (!tracked.length) rows.push({ kind: "empty", message: NO_REPOSITORIES });
    else if (!rows.length) rows.push({ kind: "empty", message: NOTHING });
    return { rows, stops, items, oldest, awaiting, shown: showing, tracked: tracked.length };
  }

  /**
   * The row the keys are on, as an index into the screen's stops. Until a key moves it, that is
   * the first Item: Home looks as it did before a header was focusable.
   */
  function focusOf(model: Model): number {
    if (state.focus === null) return Math.max(0, model.stops.findIndex((row) => row.kind === "item"));
    return Math.min(state.focus, Math.max(0, model.stops.length - 1));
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

    // The focus stays inside the stops on screen; a key past the end clamps on the way in.
    if (state.focus !== null) state.focus = Math.min(Math.max(0, state.focus), Math.max(0, model.stops.length - 1));
    const focus = focusOf(model);
    state.page = pageOf(list.rows, 2);

    // Where the focused row sits in the list, in lines from its top, so the list can scroll to it.
    const heightOf = (row: HomeRow): number => (row.kind === "item" ? 2 : 1);
    const focusHeight = model.stops[focus]?.kind === "item" ? 2 : 1;
    const total = model.rows.reduce((sum, row) => sum + heightOf(row), 0);
    let focusedAt = 0;
    let at = 0;
    let seen = -1;
    for (const row of model.rows) {
      if ((row.kind === "item" || row.kind === "header") && ++seen === focus) focusedAt = at;
      at += heightOf(row);
    }
    if (focusedAt < state.listTop) state.listTop = focusedAt;
    if (focusedAt + focusHeight > state.listTop + list.rows) state.listTop = focusedAt + focusHeight - list.rows;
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
        drawItem(frame, list, row, y, seen === focus, now, flagsX);
      } else if (row.kind === "header") {
        seen += 1;
        if (inside(list, y)) drawHeader(frame, list, row, y, seen === focus);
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
      const focused = model.stops[focus]?.kind === "item" ? model.stops[focus] : null;
      // An Item's Links are its own and the ones pointing at it.
      const links = focused ? deps.store.incomingLinks(focused.item.repo, focused.item.number).length + focused.item.links.length : 0;
      drawPreview(frame, preview, focused ? { item: focused.item, pr: focused.pr, links } : null, now, lines, state.preview);
    }

    // A repository with nothing to group is not on the screen, so the corner has nothing to age.
    return model.tracked ? cornerText(deps.poller.status(), model.oldest, state.reloading, now) : null;
  }

  /** A repository's name, and the rule that runs from it to the right edge: the band the keys sit
   * on when the focus is on it, as an Item's two rows carry theirs. */
  function drawHeader(frame: Frame, list: Rect, row: Extract<HomeRow, { kind: "header" }>, y: number, focused: boolean): void {
    const { styles, theme } = frame;
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: FOCUS_BG } : input);
    if (focused) text(frame, list.x, y, " ".repeat(list.columns), paint({}), list);
    const nameWidth = text(frame, list.x, y, row.name, paint({ ...theme.heading }), list);
    const left = list.columns - nameWidth - 1;
    if (left > 0) text(frame, list.x + nameWidth + 1, y, "─".repeat(left), paint(theme.muted), list);
  }

  /** Reloads the repositories on screen now, saying so in the corner until they all land. */
  async function reload(repos: readonly string[]): Promise<void> {
    state.reloading = true;
    deps.redraw();
    await Promise.all(repos.map((repo) => deps.poller.refreshRepo(repo)));
    state.reloading = false;
    deps.redraw();
  }

  /** The Repository view of a Tracked Repository, pushed over Home: `enter` on a group header,
   * `r` on one of its Items. */
  const repoView = (repo: string): Screen =>
    repoScreen({ repo, store: deps.store, poller: deps.poller, clock: deps.clock, open: deps.open, redraw: deps.redraw });

  /** Applies Home's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const model = modelOf();
    const focus = focusOf(model);
    const last = Math.max(0, model.stops.length - 1);
    const stop = model.stops[focus];
    const focused = stop?.kind === "item" ? stop : null;
    // `gg` and `G` go to the ends of the Items, as they did before a header was focusable.
    const itemStops = model.stops.flatMap((row, index) => (row.kind === "item" ? [index] : []));
    const firstItem = itemStops[0] ?? 0;
    const lastItem = itemStops.at(-1) ?? 0;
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

    if (input.name === "down" || (plain && input.text === "j")) return move(focus + 1);
    if (input.name === "up" || (plain && input.text === "k")) return move(focus - 1);
    if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return move(focus + state.page);
    if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return move(focus - state.page);
    if (plain && input.text === "G") return move(lastItem);
    if (plain && input.text === "g") {
      if (!state.halfG) {
        state.halfG = true;
        return true;
      }
      return move(firstItem);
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
      move(focus);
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
      // The app raises the popup and retires it on its redraw tick: Home keeps no state for it.
      return { kind: "copied", url: focused.item.url };
    }
    if (plain && input.text === "R" && alone) {
      void reload(model.shown);
      return true;
    }
    // A group header opens its repository, as `r` opens the focused Item's.
    if ((input.name === "enter" || (plain && input.text === "l" && alone)) && stop?.kind === "header") {
      return { kind: "push", screen: repoView(stop.repo) };
    }
    if (plain && input.text === "r" && alone && focused) return { kind: "push", screen: repoView(focused.item.repo) };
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
