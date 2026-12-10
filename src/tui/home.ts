// Home in the terminal: the owner's In-flight PRs and Pinned Issues, two rows each, grouped by
// repository, with the focused Item's Preview beside the list. src/home.ts decides what Home
// holds — which Items, in which order, and how old they are; this module draws that and owns what
// the keys do to what is drawn. The chrome, the Item rows and the Preview are every screen's, and
// live in chrome.ts, item-list.ts and preview.ts; the app keeps the keys every screen answers.

import { split, text, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { NO_REPOSITORIES, homeSection } from "../home.ts";
import { cornerText } from "./chrome.ts";
import { clampListTop, drawItem, inside, keyItemList } from "./item-list.ts";
import { pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import { PREVIEW_MIN_COLUMNS, drawPreview, drawRepoPreview, keyPreview, markdownLines, previewSubject, repoPreview, type PreviewView } from "./preview.ts";
import { repoScreen } from "./repo-view.ts";
import type { HelpEntry, HelpSection, Intent, ItemOpener, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

/** What the footer says Home's own keys do: the ones every screen answers are the app's, Home has
 * no pin to offer so `p` says unpin, and the Preview's keys are said only while a Preview the keys
 * can scroll is drawn, because a key this frame cannot take is noise. `?` says the same in full
 * sentences. */
const keysLine = (preview: boolean): string =>
  ["j/k move", "enter open", ...(preview ? ["J/K scroll preview"] : []), "p unpin", "r repository"].join(" · ");

/** What Home holds for one draw: the rows top to bottom, the rows the keys stop on, and what the
 * corner and the keys need to know about them. */
interface Model {
  rows: HomeRow[];
  /** The rows the keys stop on, top to bottom: each repository's header and its Items. */
  stops: Array<Extract<HomeRow, { kind: "header" | "item" }>>;
  items: Array<Extract<HomeRow, { kind: "item" }>>;
  /** When the oldest repository listing the store holds was fetched; null when it holds none. */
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
  /** A repository with nothing to group says so, in one dim line under its header. */
  | { kind: "hint"; message: string }
  | { kind: "loading" }
  | { kind: "error"; error: string }
  | { kind: "empty"; message: string };

/** What a Tracked Repository with no In-flight PR and no Pinned Issue says under its header. */
const NO_IN_FLIGHT = "no In-flight PRs";

/** What stands over a group's Pinned Issue rows, so an Issue row reads as one. */
const PINNED = "Pinned";

/** What Home needs to draw itself and answer keys: what every screen on the stack needs, and the
 * Item page `enter` and `l` push on a focused row. */
export interface HomeDeps extends ScreenDeps {
  item: ItemOpener;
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
    /** Whether the last draw put a Preview beside the list: the footer says its keys only then. */
    previewDrawn: false,
    /** Whether that Preview is a repository's summary, which nothing scrolls: the keys the Preview
     * would answer are left out of the footer and of `?` while it is. */
    repoPreview: false,
  };
  /** The repositories already asked for: one the store has never fetched is asked for once. */
  const asked = new Set<string>();
  /** The model the last draw built: `key` reads it, because a keystroke acts on what is on screen,
   * and the draw after a key builds a fresh one, so what the store holds between frames is drawn. */
  let drawn: Model | null = null;

  /** Every row Home draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const rows: HomeRow[] = [];
    const stops: Model["stops"] = [];
    const items: Model["items"] = [];
    const awaiting: string[] = [];
    const showing: string[] = [];
    // The repositories with nothing to group: they say it in one line under the groups that have rows.
    const empty: string[] = [];
    let oldest: Date | null = null;
    let stored: Date | null = null;
    // Whether the body says a repository is still on its way; a failed one says so instead.
    let loading = false;
    const status = deps.poller.status();
    const tracked = deps.store.trackedRepositories();
    for (const repo of tracked) {
      const cached = deps.store.getRepo(repo);
      const error = status.repos.find((each) => each.repo === repo)?.lastError ?? null;
      // A repository nothing has fetched yet says which one it is, as a cached group's header
      // does, and under it the poller's failure or, until one lands, that it is loading.
      if (!cached) {
        awaiting.push(repo);
        showing.push(repo);
        const pending: Model["stops"][number] = { kind: "header", repo, name: repo };
        rows.push(pending);
        stops.push(pending);
        if (error) rows.push({ kind: "error", error });
        else {
          loading = true;
          rows.push({ kind: "loading" });
        }
        continue;
      }
      // The listings the store holds, on screen or not: an Allowlist whose repositories have
      // nothing to group is loaded too, and the corner ages it rather than claiming to load.
      if (stored === null || cached.fetchedAt.getTime() < stored.getTime()) stored = cached.fetchedAt;
      const section = homeSection(deps.store, repo, error, cached);
      // The corner ages what the screen shows, and the store's listings when it shows none.
      if (section && (oldest === null || cached.fetchedAt.getTime() < oldest.getTime())) oldest = cached.fetchedAt;
      showing.push(repo);
      const header: Model["stops"][number] = { kind: "header", repo, name: section?.name ?? cached.value.repo };
      rows.push(header);
      stops.push(header);
      // A repository with nothing to group still draws its header, so its Repository view is
      // reachable from Home; what it holds is said once, under the groups that have rows.
      if (!section) {
        empty.push(cached.value.repo);
        continue;
      }
      for (const pr of section.inFlight) {
        const row: Model["items"][number] = { kind: "item", item: pr, pr, pinned: false };
        rows.push(row);
        stops.push(row);
        items.push(row);
      }
      // The Pinned Issues of a group are told apart from its PRs by their own label, not by a glyph.
      if (section.pins.length) rows.push({ kind: "hint", message: PINNED });
      for (const issue of section.pins) {
        const row: Model["items"][number] = { kind: "item", item: issue, pr: null, pinned: true };
        rows.push(row);
        stops.push(row);
        items.push(row);
      }
      if (section.error) rows.push({ kind: "error", error: section.error });
    }
    // Every Tracked Repository draws its header, so only an empty Allowlist has nothing to say.
    if (!tracked.length) rows.push({ kind: "empty", message: NO_REPOSITORIES });
    else if (empty.length) rows.push({ kind: "hint", message: `${NO_IN_FLIGHT} in ${empty.join(", ")}` });
    // A repository whose row says it is loading is what the corner says too; otherwise the corner
    // ages the store's listings, whether or not one had anything to group. A repository the poller
    // failed says so in the body, so it leaves the corner to age what is loaded.
    return { rows, stops, items, oldest: oldest ?? (loading ? null : stored), awaiting, shown: showing, tracked: tracked.length };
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
  const lines = markdownLines();

  /** Draws Home's body and says how old the data the corner ages is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    const model = modelOf();
    drawn = model;
    fetchMissing(model.awaiting);

    const muted = styles.style(theme.muted);
    // One blank column between the list and the Preview's box, so the list's rules end short of it.
    const side = body.columns >= PREVIEW_MIN_COLUMNS ? (split(body, "columns", [-55, -45], 1) as [Rect, Rect]) : null;
    const list = side ? side[0] : body;
    const preview = side ? side[1] : null;
    state.previewDrawn = preview !== null;
    state.repoPreview = false;

    // The focus stays inside the stops on screen; a key past the end clamps on the way in.
    if (state.focus !== null) state.focus = Math.min(Math.max(0, state.focus), Math.max(0, model.stops.length - 1));
    const focus = focusOf(model);
    state.page = pageOf(list.rows, 2);

    // Where the focused row sits in the list, in lines from its top, so the list can scroll to it.
    const hintWidth = Math.max(1, list.columns - 2);
    const hintLines = (message: string): string[] => wrap(message, hintWidth);
    const heightOf = (row: HomeRow): number =>
      row.kind === "item" ? 2 : row.kind === "hint" ? hintLines(row.message).length : 1;
    const focusHeight = model.stops[focus]?.kind === "item" ? 2 : 1;
    const total = model.rows.reduce((sum, row) => sum + heightOf(row), 0);
    let focusedAt = 0;
    let at = 0;
    let seen = -1;
    for (const row of model.rows) {
      if ((row.kind === "item" || row.kind === "header") && ++seen === focus) focusedAt = at;
      at += heightOf(row);
    }
    state.listTop = clampListTop({ top: state.listTop, rows: list.rows, total }, focusedAt, focusHeight);

    at = 0;
    seen = -1;
    for (const row of model.rows) {
      const height = heightOf(row);
      const y = list.y + at - state.listTop;
      if (row.kind === "item") {
        seen += 1;
        drawItem(frame, list, row, y, seen === focus, now);
      } else if (row.kind === "header") {
        seen += 1;
        if (inside(list, y)) drawHeader(frame, list, row, y, seen === focus);
      } else if (row.kind === "hint") {
        hintLines(row.message).forEach((line, i) => {
          if (inside(list, y + i)) text(frame, list.x + 2, y + i, line, muted, list);
        });
      } else if (row.kind === "loading") {
        if (inside(list, y)) text(frame, list.x + 2, y, "loading…", muted, list);
      } else if (row.kind === "error") {
        if (inside(list, y)) {
          text(frame, list.x + 4, y, `could not refresh: ${row.error}`, styles.style({ fg: palette().tone.bad }), list);
        }
      } else {
        wrap(row.message, list.columns).forEach((line, i) => {
          if (inside(list, y + i)) text(frame, list.x, y + i, line, muted, list);
        });
      }
      at += height;
    }

    if (preview) {
      // A repository's header has no Item to preview: the Preview says what the store already holds
      // for it, and fetches nothing of its own.
      const stop = model.stops[focus];
      const repository = stop?.kind === "header" ? repoPreview(deps.store, stop.repo) : null;
      state.repoPreview = repository !== null;
      if (repository) drawRepoPreview(frame, preview, repository, now, state.preview);
      else drawPreview(frame, preview, previewSubject(deps.store, stop?.kind === "item" ? stop : null), now, lines, state.preview);
    }

    // Nothing on the screen still ages the store's listings; only an empty Allowlist has no age.
    return model.tracked ? cornerText(deps.poller.status(), model.oldest, state.reloading, now) : null;
  }

  /** A repository's name, and the rule that runs from it to the right edge: the band the keys sit
   * on when the focus is on it, as an Item's two rows carry theirs. */
  function drawHeader(frame: Frame, list: Rect, row: Extract<HomeRow, { kind: "header" }>, y: number, focused: boolean): void {
    const { styles, theme } = frame;
    const { focusBg } = palette();
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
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

  /** The Repository view of a Tracked Repository, pushed over Home: `enter` or `r` on a group
   * header, `r` on one of its Items. */
  const repoView = (repo: string): Screen => repoScreen({ ...deps, repo });

  /** Applies Home's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const model = drawn ?? modelOf();
    const focus = focusOf(model);
    const last = Math.max(0, model.stops.length - 1);
    const stop = model.stops[focus];
    const focused = stop?.kind === "item" ? stop : null;
    // `gg` and `G` go to the ends of the Items, as they did before a header was focusable; with no
    // Items at all, they go to the ends of the stops: the first header and the last.
    const itemStops = model.stops.flatMap((row, index) => (row.kind === "item" ? [index] : []));
    const firstItem = itemStops[0] ?? 0;
    const lastItem = itemStops.at(-1) ?? last;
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

    // The keys every list answers: one Item, half a page, the focused Item's link.
    const step = keyItemList(input, frame, { focus, page: state.page, focused, open: deps.open });
    if (typeof step === "number") return move(step);
    if (step !== null) return step;
    if (plain && input.text === "G") return move(lastItem);
    if (plain && input.text === "g") {
      if (!state.halfG) {
        state.halfG = true;
        return true;
      }
      return move(firstItem);
    }
    if (keyPreview(state.preview, input)) return true;
    if (plain && input.text === "p" && alone) {
      if (!focused?.pinned || !deps.store.unpin(focused.item.repo, focused.item.number)) return false;
      // The Item is gone, so the focus is on another one now: its Preview starts at its own top.
      move(focus);
      // The store changed under the model: the next key reads it again.
      drawn = null;
      deps.redraw();
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void reload(model.shown);
      return true;
    }
    // A group header opens its repository, as `r` opens the focused Item's.
    if ((input.name === "enter" || (plain && input.text === "l" && alone)) && stop?.kind === "header") {
      return { kind: "push", screen: repoView(stop.repo) };
    }
    // The focused Item opens its page, as `r` opens its repository.
    if (input.name === "enter" || (plain && input.text === "l" && alone)) {
      if (!focused) return false;
      return { kind: "push", screen: deps.item(focused.item.repo, focused.item.number) };
    }
    if (plain && input.text === "r" && alone && stop) {
      return { kind: "push", screen: repoView(stop.kind === "header" ? stop.repo : stop.item.repo) };
    }
    return false;
  }

  /** Home's keys, grouped as the keymap groups them: the ones every screen answers, then Home's own.
   * `J`/`K` are said only while a Preview stands beside the list that they can scroll: a
   * repository's summary has nothing to scroll, and a key the screen cannot take is noise. */
  const help = (): readonly HelpSection[] => {
    const scroll = state.previewDrawn && !state.repoPreview;
    return [
      {
        name: EVERYWHERE,
        entries: [
          ["j k, ↑ ↓", "move between Items"],
          ["d u, ctrl-d ctrl-u", "half a page"],
          ["gg / G", "first Item / last Item"],
          ["/", "open Search"],
          ["R", "reload every repository"],
          ["?", "this help (? or esc closes it)"],
          ["q ctrl-c", "quit"],
        ],
      },
      {
        name: "Home",
        entries: [
          ["enter l", "open the Item or its repository"],
          ["r", "open the focused row's repository"],
          ...(scroll ? [["J K, D U", "scroll the Preview"] as HelpEntry] : []),
          ["p", "unpin the Pinned Issue"],
          ["o", "open on GitHub"],
          ["y", "copy the link"],
        ],
      },
    ];
  };

  return {
    breadcrumb: () => ["Home"],
    draw,
    key,
    hints: () => keysLine(state.previewDrawn && !state.repoPreview),
    helpTitle: () => "Keys on Home",
    help,
  };
}
