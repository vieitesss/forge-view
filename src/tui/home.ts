// Home in the terminal: the owner's In-flight PRs and Pinned Issues, two rows each, grouped by
// repository, with the focused Item's Preview beside the list. src/home.ts decides what Home
// holds — which Items, in which order, and how old they are; this module draws that and owns what
// the keys do to what is drawn. What every list screen does with its rows — the focus, the scroll,
// the list keys, the Preview beside them — is list-screen.ts's; the chrome, the Item rows and the
// Preview are chrome.ts's, item-list.ts's and preview.ts's; the app keeps the keys every screen
// answers.

import { center, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { NOTHING_TITLE, NO_REPOSITORIES_LINE, NO_REPOSITORIES_TITLE, homeEntries, homeSection, nothingLine } from "../home.ts";
import type { LocalBranch } from "../local/index.ts";
import { UNCOMMITTED_MARK } from "../marks.ts";
import { cornerText } from "./chrome.ts";
import { paneLog, type PaneSink } from "./encode.ts";
import { drawn } from "./icons.ts";
import { drawItem, inside } from "./item-list.ts";
import { createLabelsOverlay } from "./labels-list.ts";
import { createLinksOverlay } from "./links-tab.ts";
import { ITEM_ROWS, createListScreen, listColumns, tabHint, type ListSpec, type PaneFocus } from "./list-screen.ts";
import { markdownLines } from "./markdown.ts";
import { palette } from "./palette.ts";
import { drawLocalBranchPreview, drawPreview, drawRepoPreview, previewSubject, repoPreview } from "./preview.ts";
import { repoScreen } from "./repo-view.ts";
import type { HelpEntry, HelpSection, HomePoller, Intent, ItemOpener, LocalBranchOpener, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

/** What the footer says Home's own keys do: the ones every screen answers are the app's, Home has
 * no pin to offer so `p` says unpin, and the keys that scroll the Preview are said only while the
 * Preview the keys are in has something to scroll, because a key this frame cannot take is noise.
 * The entries follow the pane the keys are in: with the Preview focused they scroll it, and `tab`
 * says which pane comes next wherever it moves the keys — into a Preview that scrolls, or back out
 * of one, which is the only way out of the summary a refresh can leave them in. `?` says the same
 * in full sentences. */
const keysLine = (drawn: boolean, scrolls: boolean, focus: PaneFocus): string => {
  const preview = drawn && focus === "preview";
  const tab = tabHint(scrolls || preview, focus);
  return [
    ...(preview ? (scrolls ? ["j/k scroll preview"] : []) : ["j/k move"]),
    "enter open",
    "L Links",
    "t Labels",
    ...(tab === null ? [] : [tab]),
    ...(scrolls && !preview ? ["J/K scroll"] : []),
    // `w` is the Preview's wherever the keys are, as `J`/`K` are.
    ...(scrolls ? ["w wrap"] : []),
    "p unpin",
    "r repo",
  ].join(" · ");
};

/** The key this front end opens Search with, as the words Home shares name it here. */
const SEARCH_KEY = "/";

/** What Home's list pane is called on its top border: everything it holds, in one name. */
const LIST_TITLE = "Your PRs and Issues";

/** What an empty Allowlist adds under the sentence: the TUI's own way to track the first one, in
 * place of the CLI's command. */
const TRACK_ACTION = `Press ${SEARCH_KEY} and type owner/name to track one.`;

/** What an empty Home's footer says: only the keys this frame answers, so nothing it cannot take is
 * promised. `R` reloads the Tracked Repositories the Allowlist holds, so it is said only when it
 * holds one. */
const emptyKeys = (tracked: number): string => ["/ search", ...(tracked > 0 ? ["R reload"] : []), "? help", "q quit"].join(" · ");

/** What an empty Home says: the title and the sentence saying how an Item reaches Home, which
 * src/home.ts owns, and the step this front end adds under them. */
interface EmptyHome {
  title: string;
  line: string;
  /** The next step, for the empty Allowlist only: with nothing on Home, the sentence already names
   * the key that searches, and there is nothing else to add. */
  action: string | null;
}

/** What Home holds for one draw: the rows top to bottom, what stands in their place when it holds
 * none, and what the corner and the keys need to know about them. */
interface Model {
  /** The rows top to bottom: empty only when `empty` says what stands in the body instead. */
  rows: HomeRow[];
  /** What an empty Home says, or null when it has rows to draw. */
  empty: EmptyHome | null;
  /** When the oldest repository listing the store holds was fetched; null when it holds none. */
  oldest: Date | null;
  /** Tracked Repositories the store has never fetched: the screen asks for them once. */
  awaiting: string[];
  /** Every Tracked Repository, in Allowlist order: what `R` reloads, a hidden one included. */
  shown: string[];
  /** How many repositories the Allowlist holds: with none, the corner has nothing to age. */
  tracked: number;
}

type HomeRow =
  /** A repository's group header: `repo` is the Allowlist's spelling, `name` GitHub's. */
  | { kind: "header"; repo: string; name: string }
  | { kind: "item"; item: Item; pr: ListedPR | null; pinned: boolean }
  /** One Local branch of the repository above it. */
  | { kind: "local-branch"; branch: LocalBranch }
  /** A dim line between a group's rows: the label over its Pinned Issues. */
  | { kind: "hint"; message: string }
  | { kind: "loading" }
  | { kind: "error"; error: string };

/** What stands over a group's Pinned Issue rows, so an Issue row reads as one. */
const PINNED = "Pinned";

/** What Home needs to draw itself and answer keys: what every screen on the stack needs, the Item
 * and Local branch pages `enter` and `l` push on a focused row, and the ask for the repositories
 * the store has never fetched, which the poller starts off the drawing frame's turn. */
export interface HomeDeps extends ScreenDeps {
  item: ItemOpener;
  localBranch: LocalBranchOpener;
  poller: HomePoller;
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

/** What a Local branch's second row says, muted as an Item's author and age are: its worktree
 * folder, PR number and Unpushed count, or, for a prunable worktree, that it is prunable and where
 * it was. */
function localBranchMeta(branch: LocalBranch): string {
  const parts = branch.prunable ? ["prunable", branch.worktreePath] : [branch.worktreeFolder];
  if (branch.prNumber !== null) parts.push(`#${branch.prNumber}`);
  if (!branch.prunable && branch.lastPushed !== null) parts.push(`${branch.unpushedCount} unpushed`);
  return parts.join(" · ");
}

/** One Local branch's two rows, laid out as an Item's are so the list reads in one column: the
 * uncommitted Mark when it has changes and the branch name, then its worktree, PR number and
 * Unpushed count, muted — both on the focus band while the keys are on it. */
function drawLocalBranch(frame: Frame, list: Rect, branch: LocalBranch, y: number, focused: boolean, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { tone, focusBg } = palette();
  const mark = branch.dirty ? drawn(UNCOMMITTED_MARK) : null;
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
  if (focused) {
    for (const band of [y, y + 1]) if (inside(list, band)) text(frame, list.x, band, " ".repeat(list.columns), paint({}), list);
  }
  const width = Math.max(0, list.columns - 4);
  if (inside(list, y)) {
    if (mark) text(frame, list.x + 2, y, mark.glyph, paint({ fg: tone[mark.tone] }), list);
    const shown = truncate(branch.branch, width);
    text(frame, list.x + 4, y, shown, paint({ bold: focused }), list);
    log?.line(["local-branch", shown, ...(branch.dirty ? ["uncommitted"] : [])], shown === branch.branch ? undefined : branch.branch);
  }
  if (!inside(list, y + 1)) return;
  const meta = localBranchMeta(branch);
  const shownMeta = truncate(meta, width);
  text(frame, list.x + 4, y + 1, shownMeta, paint(theme.muted), list);
  log?.line(shownMeta, shownMeta === meta ? undefined : meta);
}

/** One of Home's rows: an Item's two rows, a Local branch's row, its repository's header, the label
 * over its Pinned Issues, its loading line or its error — the focusable rows on the focus band when
 * the keys are on them — and nothing else: what an empty Home says is drawn in the middle of the
 * body, not as a row. What the row says, as data, is recorded to `log` for a Debug comment. */
function drawHomeRow(row: HomeRow, frame: Frame, list: Rect, y: number, focused: boolean, now: number, log?: PaneSink): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  if (row.kind === "item") {
    drawItem(frame, list, row, y, focused, now, false, log);
  } else if (row.kind === "local-branch") {
    drawLocalBranch(frame, list, row.branch, y, focused, log);
  } else if (row.kind === "header") {
    if (inside(list, y)) {
      drawHeader(frame, list, row, y, focused);
      log?.line(["h", row.name], widthOf(row.name) > list.columns ? row.name : undefined);
    }
  } else if (row.kind === "hint") {
    wrap(row.message, Math.max(1, list.columns - 2)).forEach((line, i) => {
      if (!inside(list, y + i)) return;
      text(frame, list.x + 2, y + i, line, muted, list);
      log?.line(line);
    });
  } else if (row.kind === "loading") {
    if (!inside(list, y)) return;
    text(frame, list.x + 2, y, "loading…", muted, list);
    log?.line("loading…");
  } else if (row.kind === "error" && inside(list, y)) {
    text(frame, list.x + 4, y, `could not refresh: ${row.error}`, styles.style({ fg: palette().tone.bad }), list);
    log?.line(["e", row.error]);
  }
}

/** An empty Home's words in the middle of the body, between the top bar and the rule: the title, the
 * sentence, and the step this front end adds, a blank line apart and each line centred. With no rows
 * there is no list pane and no Preview, so the block takes the whole body, and it wraps only when
 * the window is too narrow to hold it. */
function drawEmpty(frame: Frame, body: Rect, empty: EmptyHome): void {
  const { styles, theme } = frame;
  const width = Math.max(1, body.columns - 2);
  const wrapped = (words: string): [string, StyleInput][] => wrap(words, width).map((each) => [each, theme.muted]);
  const lines: [string, StyleInput][] = [
    ...wrap(empty.title, width).map((each): [string, StyleInput] => [each, theme.heading]),
    ["", theme.muted],
    ...wrapped(empty.line),
  ];
  if (empty.action !== null) lines.push(["", theme.muted], ...wrapped(empty.action));
  const widest = Math.max(...lines.map(([words]) => widthOf(words)));
  // `center` puts the block's box in the middle of the body; each line goes in the middle of it.
  const box = center(body, widest, lines.length);
  lines.forEach(([words, style], at) => {
    if (words !== "") text(frame, box.x + Math.floor((widest - widthOf(words)) / 2), box.y + at, words, styles.style(style), body);
  });
}

/** What Home tells the list skeleton: a repository's header, its Items and its Local branches are the
 * stops, and the rows between them — a Pinned label, a loading line, an error — are drawn and
 * scrolled past, never focused. `gg` and `G` go to the ends of the focusable rows, past the headers
 * over them; with none at all, they go to the ends of the stops: the first header and the last. */
const SPEC: Omit<ListSpec<HomeRow>, "beside"> = {
  height: (row, columns) => (row.kind === "item" || row.kind === "local-branch" ? ITEM_ROWS : row.kind === "hint" ? wrap(row.message, Math.max(1, columns - 2)).length : 1),
  stop: (row) => row.kind === "item" || row.kind === "local-branch" || row.kind === "header",
  start: (stops) => Math.max(0, stops.findIndex((row) => row.kind === "item" || row.kind === "local-branch")),
  end: (stops) => stopIndexes(stops).at(-1) ?? Math.max(0, stops.length - 1),
  draw: drawHomeRow,
  id: (row) => (row.kind === "item" ? `${row.item.repo}#${row.item.number}` : row.kind === "local-branch" ? `${row.branch.repository} ${row.branch.branch}` : row.kind === "header" ? row.repo : ""),
};

/** The stops that are not a header, as their indexes: the ends `gg` and `G` reach. */
const stopIndexes = (stops: readonly HomeRow[]): number[] =>
  stops.flatMap((row, index) => (row.kind === "item" || row.kind === "local-branch" ? [index] : []));

export function homeScreen(deps: HomeDeps): Screen {
  const state = {
    /** Whether `R`'s reload is in flight: the corner says so until every repository lands. */
    reloading: false,
    /** Whether the Preview drawn beside the list is a repository's summary, which nothing scrolls:
     * the keys the Preview would answer are left out of the footer and of `?` while it is. */
    repoPreview: false,
  };
  /** The repositories already asked for: one the store has never fetched is asked for once. */
  const asked = new Set<string>();
  /** The model the last draw built: `key` reads it, because a keystroke acts on what is on screen,
   * and the draw after a key builds a fresh one, so what the store holds between frames is drawn. */
  let drawn: Model | null = null;
  /** What the last draw put on screen, as a Debug comment's file writes it: the panes and the rows in
   * them, recorded as they were drawn. */
  const log = paneLog();

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  const lines = markdownLines();

  const pane = createListScreen<HomeRow>(
    {
      ...SPEC,
      // `tab` moves the keys into the Preview beside the list and back.
      tabFocus: true,
      // A repository's header has no Item to preview: the Preview says what the store already holds
      // for it, and fetches nothing of its own. A Local branch row's Preview reads the snapshot it
      // already holds, so it runs no git either.
      beside: (frame, box, stop, now, view, focused, sink) => {
        const repository = stop?.kind === "header" ? repoPreview(deps.store, stop.repo) : null;
        const branch = stop?.kind === "local-branch" ? stop.branch : null;
        state.repoPreview = repository !== null || branch !== null;
        if (repository) drawRepoPreview(frame, box, repository, now, view, focused, sink);
        else if (branch) drawLocalBranchPreview(frame, box, branch, view, focused, sink);
        else drawPreview(frame, box, previewSubject(deps.store, stop?.kind === "item" ? stop : null), now, lines, view, focused, sink);
        return repository === null && branch === null;
      },
    },
    deps,
  );

  /** The model the keys, the footer and `?` read: the last draw's, because a keystroke acts on what
   * is on screen, or one built now when nothing has drawn yet. */
  const current = (): Model => drawn ?? modelOf();

  /** The Links list `L` opens over the Preview. */
  const links = createLinksOverlay({
    store: deps.store,
    open: deps.open,
    item: deps.item,
  });

  /** The Labels list `t` opens over the Preview. */
  const labels = createLabelsOverlay();

  /** Every row Home draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const rows: HomeRow[] = [];
    const awaiting: string[] = [];
    const showing: string[] = [];
    let oldest: Date | null = null;
    let stored: Date | null = null;
    // Whether the body says a repository is still on its way; a failed one says so instead.
    let loading = false;
    const status = deps.poller.status();
    const localStatus = deps.poller.localStatus?.() ?? [];
    const tracked = deps.store.trackedRepositories();
    const pushSection = (section: NonNullable<ReturnType<typeof homeSection>>): void => {
      rows.push({ kind: "header", repo: section.repo, name: section.name });
      let pinnedLabel = false;
      for (const entry of homeEntries(section)) {
        if (entry.kind === "pr") rows.push({ kind: "item", item: entry.pr, pr: entry.pr, pinned: false });
        else if (entry.kind === "local") rows.push({ kind: "local-branch", branch: entry.branch });
        else {
          if (!pinnedLabel) {
            // The Pinned Issues of a group are told apart from its PRs by their own label, not by a glyph.
            rows.push({ kind: "hint", message: PINNED });
            pinnedLabel = true;
          }
          rows.push({ kind: "item", item: entry.item, pr: null, pinned: true });
        }
      }
      if (section.error) rows.push({ kind: "error", error: section.error });
      if (section.localError) rows.push({ kind: "error", error: section.localError });
    };
    for (const repo of tracked) {
      const cached = deps.store.getRepo(repo);
      const error = status.repos.find((each) => each.repo === repo)?.lastError ?? null;
      const local = localStatus.find((each) => each.repo === repo) ?? { branches: [], lastError: null };
      // A repository nothing has fetched yet says which one it is, as a cached group's header
      // does, and under it its Local branches and errors, or the poller's failure, or that it is
      // loading until one lands.
      if (!cached) {
        awaiting.push(repo);
        showing.push(repo);
        const section = homeSection(deps.store, repo, error, cached, local);
        if (section) pushSection(section);
        else {
          rows.push({ kind: "header", repo, name: repo });
          loading = true;
          rows.push({ kind: "loading" });
        }
        continue;
      }
      // The listings the store holds, on screen or not: an Allowlist whose repositories have
      // nothing to group is loaded too, and the corner ages it rather than claiming to load.
      if (stored === null || cached.fetchedAt.getTime() < stored.getTime()) stored = cached.fetchedAt;
      const section = homeSection(deps.store, repo, error, cached, local);
      // The corner ages what the screen shows, and the store's listings when it shows none.
      if (section && (oldest === null || cached.fetchedAt.getTime() < oldest.getTime())) oldest = cached.fetchedAt;
      showing.push(repo);
      // A repository with nothing to group draws nothing: neither a header nor a line of its own.
      if (!section) continue;
      pushSection(section);
    }
    // Only an empty Allowlist, or one whose every repository is hidden, has nothing to draw: the
    // empty Allowlist says how to track one, the other says nothing is on Home yet.
    let empty: EmptyHome | null = null;
    if (!tracked.length) empty = { title: NO_REPOSITORIES_TITLE, line: NO_REPOSITORIES_LINE, action: TRACK_ACTION };
    else if (!rows.length) empty = { title: NOTHING_TITLE, line: nothingLine(SEARCH_KEY), action: null };
    // A repository whose row says it is loading is what the corner says too; otherwise the corner
    // ages the store's listings, whether or not one had anything to group. A repository the poller
    // failed says so in the body, so it leaves the corner to age what is loaded.
    return { rows, empty, oldest: oldest ?? (loading ? null : stored), awaiting, shown: showing, tracked: tracked.length };
  }

  /** Asks the poller for every repository on screen that nothing has fetched yet. The poller
   * starts them in a later turn, so the frame that noticed them is drawn first. */
  function fetchMissing(awaiting: readonly string[]): void {
    const ask: string[] = [];
    for (const repo of awaiting) {
      if (asked.has(repo)) continue;
      asked.add(repo);
      ask.push(repo);
    }
    if (ask.length) deps.poller.refreshMissing(ask, () => deps.redraw());
  }

  /** The Item the keys are on, as the two lists need it: only an Item row has one. */
  const itemOf = (stop: HomeRow | null): Item | null => (stop?.kind === "item" ? stop.item : null);

  /** Draws Home's body and says how old the data the corner ages is. */
  function draw(frame: Frame, body: Rect): string | null {
    const now = deps.clock();
    const model = modelOf();
    drawn = model;
    // A fresh picture every draw: the panes this frame puts on screen are what a Debug comment keeps.
    log.clear();
    // Keeps the lists on the Item they were opened on: once the keys are on another row, or the Item
    // is off Home, a list closes rather than holding Home's keys for an Item it does not show.
    const stop = itemOf(pane.focusedStop(model.rows).stop);
    links.sync(stop);
    labels.sync(stop);
    fetchMissing(model.awaiting);
    // Until the Preview says otherwise, what stands beside the list is one the keys can scroll.
    state.repoPreview = false;
    if (model.empty) drawEmpty(frame, body, model.empty);
    else {
      const columns = listColumns(body);
      // A list (`L`, `t`) stands over the Preview, or over the list when the terminal draws no
      // Preview, inside that pane's border: the box blanks a gap in the pane's own lines and never
      // splices the pieces of its border with the box's. It takes the keys where it draws, and only
      // where it draws: a terminal with no room for one whole entry leaves the panes the border that
      // marks them.
      const paneBox = columns.preview ?? columns.list;
      const boxed = links.box(frame, paneBox, stop);
      const labelsBoxed = labels.box(frame, paneBox, stop);
      pane.draw(frame, columns, model.rows, now, LIST_TITLE, log);
      links.draw(frame, boxed, log);
      labels.draw(frame, labelsBoxed, log);
    }
    // Nothing on the screen still ages the store's listings; only an empty Allowlist has no age.
    return model.tracked ? cornerText(deps.poller.status(), model.oldest, state.reloading, now) : null;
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
    const model = current();
    // A key that moved off the Item a list was opened on closes it, before the key reaches Home.
    const focusedItem = itemOf(pane.focusedStop(model.rows).stop);
    links.sync(focusedItem);
    labels.sync(focusedItem);
    const { stop, at } = pane.focusedStop(model.rows);
    const focused = stop?.kind === "item" ? stop : null;
    // A list holds Home's keys while it is over the Preview, as it holds the Item page's: the mouse
    // too, so the page behind ignores it.
    if (links.isOpen() && focused) return links.key(input, frame, focused.item);
    if (labels.isOpen() && focused) return labels.key(input, frame, focused.item);
    // An empty Home draws nothing to point at. A second click answers the key `enter` does.
    if (input.name === "mouse") {
      const again = model.empty ? false : pane.mouse(input, model.rows);
      return typeof again === "boolean" ? again : key(again, frame);
    }
    const plain = !input.ctrl && !input.alt;
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const alone = input.alone;
    // An empty Home draws no list and no Preview beside it: `tab` would move the keys into a pane
    // that is not there, and the rows that land later would open with the keys in it.
    const step = input.name === "tab" && model.empty ? false : pane.key(input, frame, model.rows, focused);
    if (step !== false) return step;
    // A group header opens its repository, as `r` opens the focused Item's. The list's keys ran
    // first, so the key that opens it forgets a half `g` chord, as it did before a header could be
    // focused.
    if ((input.name === "enter" || (plain && input.text === "l" && alone)) && stop?.kind === "header") {
      return { kind: "push", screen: repoView(stop.repo) };
    }
    // A Local branch row opens its Local branch page; a prunable one has no readable gitdir, so
    // the app's opener returns null and nothing opens, running no git in it.
    if ((input.name === "enter" || (plain && input.text === "l" && alone)) && stop?.kind === "local-branch") {
      const page = deps.localBranch(stop.branch.repository, stop.branch.branch);
      return page === null ? false : { kind: "push", screen: page };
    }
    // `L` and `t` open the focused Item's Links and Labels lists, as they do on the Item page: an
    // Item with none to list opens nothing, and a group header is not an Item.
    if (plain && input.text === "L" && alone && focused) return links.open(focused.item);
    if (plain && input.text === "t" && alone && focused) return labels.open(focused.item);
    if (plain && input.text === "p" && alone) {
      if (!focused?.pinned || !deps.store.unpin(focused.item.repo, focused.item.number)) return false;
      // The Item is gone, so the focus is on another one now: its Preview starts at its own top.
      pane.move(at);
      // The store changed under the model: the next key reads it again.
      drawn = null;
      deps.redraw();
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void reload(model.shown);
      return true;
    }
    // `r` opens the focused row's repository: a header's, or the one its Item or Local branch belongs to.
    if (plain && input.text === "r" && alone) {
      const repo = stop?.kind === "header" ? stop.repo : stop?.kind === "local-branch" ? stop.branch.repository : focused?.item.repo;
      if (repo) return { kind: "push", screen: repoView(repo) };
    }
    return false;
  }

  /** Home's keys, grouped as the keymap groups them: the ones every screen answers, then Home's own.
   * `J`/`K` are said only while a Preview stands beside the list that they can scroll: a
   * repository's summary has nothing to scroll, and a key the screen cannot take is noise. So is
   * `tab`, which stays in the list while such a Preview stands there. An empty Home says only the
   * keys it answers: the ones that need a row are not offered. */
  const help = (): readonly HelpSection[] => {
    const model = current();
    const scroll = pane.previewDrawn() && !state.repoPreview;
    // The rows that move need a row to move on, and `R` reloads the Tracked Repositories the
    // Allowlist holds: an empty Home or an empty Allowlist says the keys it answers and no more.
    const everywhere: HelpEntry[] = [
      ...(model.empty
        ? []
        : ([
            ["j k, ↑ ↓", "move between Items"],
            ["d u, ctrl-d ctrl-u", "half a page"],
            ["gg / G", "first Item / last Item"],
          ] as HelpEntry[])),
      ["/", "open Search"],
      ...(model.tracked > 0 ? [["R", "reload every repository"] as HelpEntry] : []),
      ["?", "this help (? or esc closes it)"],
      ["q ctrl-c", "quit"],
    ];
    // An empty Home draws no list and no Preview beside it: there is nothing for Home's own keys.
    if (model.empty) return [{ name: EVERYWHERE, entries: everywhere }];
    return [
      { name: EVERYWHERE, entries: everywhere },
      {
        name: "Home",
        entries: [
          ["enter l", "open Item, repo or Local branch"],
          ["r", "open the focused row's repository"],
          ["L t", "open Links or Labels list"],
          ...(scroll || pane.focus() === "preview" ? [["tab / shift+tab", "switch to the Preview and back"] as HelpEntry] : []),
          ...(scroll ? [["J K, D U", "scroll the Preview"] as HelpEntry] : []),
          ...(scroll ? [["w", "wrap the Preview's code, or cut it"] as HelpEntry] : []),
          ...(scroll ? [["← →", "step the Preview's code sideways"] as HelpEntry] : []),
          ["p", "unpin the Pinned Issue"],
          ["o", "open on GitHub"],
          ["y", "copy the link"],
          ...pane.mouseHelp(),
        ],
      },
      ...links.help(),
      ...labels.help(),
    ];
  };

  return {
    breadcrumb: () => ["Home"],
    draw,
    key,
    forgetMouse: () => {
      pane.forgetMouse();
      links.forgetMouse();
    },
    wantsMouse: () => drawn !== null && drawn.empty === null,
    // What a Debug comment writes of this screen: its kind, the pane that differs from the default
    // Home opens on when the keys are in the Preview, and the panes the last draw put on screen.
    encode: () => ({
      stack: { s: "home", ...(pane.focus() === "list" ? {} : { f: pane.focus() }) },
      panes: log.panes(),
    }),
    hints: () => {
      // A Preview drawn beside the list is the only one the keys can reach, and the footer says so.
      const drawn = pane.previewDrawn();
      return keysLine(drawn, drawn && !state.repoPreview, pane.focus());
    },
    // An empty Home says its whole footer: the app's keys include ones no row here can take. A list
    // says its own while it is over Home, as it does on the Item page.
    footer: () => {
      const model = current();
      // The footer says a list's own keys only while it still stands over the Item it was opened on.
      const stop = itemOf(pane.focusedStop(model.rows).stop);
      links.sync(stop);
      labels.sync(stop);
      return model.empty ? emptyKeys(model.tracked) : (labels.footer() ?? links.footer());
    },
    helpTitle: () => "Keys on Home",
    help,
  };
}
