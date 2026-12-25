// One Tracked Repository in the terminal: its PRs and its Issues, each with an Open and a Closed
// list, two-row Items with the focused one's Preview beside them. src/repo.ts holds the lists'
// empty messages and the closed window this screen shows; this module draws the repository's
// tabs and owns what the keys do to what is drawn. What every list screen does with its rows
// lives in list-screen.ts; the chrome, the Item rows and the Preview live in chrome.ts,
// item-list.ts and preview.ts; the app keeps the keys every screen answers.

import { split, text, wrap, type Frame, type Key, type Rect } from "tui";

import type { RepoItems } from "../github/index.ts";
import type { Item } from "../github/index.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import { togglePin, untrack, untrackPrompt } from "../track.ts";
import { cornerText, drawTabRow } from "./chrome.ts";
import { createCodeTab, type CodeTab } from "./code-tab.ts";
import { paneLog, type PaneSink } from "./encode.ts";
import { drawItem, inside, type ItemRow } from "./item-list.ts";
import { NOT_TRACKED } from "./item-view.ts";
import { createListScreen, ITEM_ROWS, listColumns, tabHint, type ListSpec, type PaneFocus } from "./list-screen.ts";
import { createLabelsOverlay } from "./labels-list.ts";
import { createLinksOverlay } from "./links-tab.ts";
import { markdownLines } from "./markdown.ts";
import { palette } from "./palette.ts";
import { drawPreview, previewSubject } from "./preview.ts";
import type { HelpEntry, HelpSection, Intent, ItemOpener, RefreshPoller, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

/** The three tabs, in the order the keys number them: `1` Code, `2` PRs, `3` Issues. */
const TABS = ["code", "prs", "issues"] as const;
type Tab = (typeof TABS)[number];
/** The two tabs that hold a list: each has an open and a closed list. */
type ListTab = Exclude<Tab, "code">;

/** Which of a tab's two lists is on screen: `c` swaps the active tab's. */
type List = "open" | "closed";

/** How many rows the tab strip takes: one row of tab labels. */
const TABS_ROWS = 1;

/** What a tab is called on its label. */
const TAB_NAME: Record<Tab, string> = { code: "Code", prs: "PRs", issues: "Issues" };

/** What a tab's list is called on the list pane's top border, ahead of the tab's name. */
const LIST_NAME: Record<List, string> = { open: "Open", closed: "Closed" };

/** What the footer says this screen's own keys do: the ones every screen answers are the app's, and
 * the Preview's keys are said only while a Preview is drawn, because a key this frame cannot take is
 * noise. `tab` names the pane the keys move to, as it does on Home. An open confirm is the question
 * and nothing else, so it says the whole footer. */
const keysLine = (drawn: boolean, focus: PaneFocus): string => {
  const tab = tabHint(drawn, focus);
  return [
    "j/k move",
    "enter open",
    // As on Home: `L` and `t` open the focused Item's Links or Labels list over the Preview, when a
    // Preview is drawn or not, and the boxes they draw are the same ones.
    "L Links",
    "t Labels",
    "1/2/3 gp/gi",
    "c open/closed",
    "x untrack",
    ...(tab === null ? [] : [tab]),
    ...(drawn ? ["J/K scroll preview", "w wrap"] : []),
  ].join(" · ");
};

/** What the footer says on the Code tab: the focused pane's keys, the wide column's own keys where
 * they work, then the app's common tail. `o y link` and `R reload` are the tail's, as on every
 * screen. */
const codeKeysLine = (code: CodeTab): string => {
  if (!code.wide()) return ["j/k scroll", "d/u page", "gg/G ends", "w wrap", "1/2/3 gp/gi", "x untrack"].join(" · ");
  if (code.filesFocused()) {
    return ["j/k move", "space fold", "l unfold", "h climb", "tab", "F files", "gf files", "go/gd", "< > =", "x untrack"].join(" · ");
  }
  const keys = ["j/k scroll", "d/u page", "gg/G ends", "w wrap"];
  if (code.filesShown()) keys.push("tab");
  keys.push("F files", "gf files", "go/gd");
  if (code.filesShown()) keys.push("< > =", "1/2/3 gp/gi");
  else keys.push("1/2/3 gp/gi", "x untrack");
  return keys.join(" · ");
};

/** What a tab's list draws, top to bottom: its Items, then the lines that stand under them. */
type RepoRow =
  /** An Item, and whether it is a Pinned Issue: this list is the one that draws the pin for it. */
  | { kind: "item"; row: ItemRow; pinned: boolean }
  /** The poller's last failure for this repository. */
  | { kind: "error"; error: string }
  /** What the list says when it has no rows: src/repo.ts's words, or that nothing tracks it. */
  | { kind: "empty"; message: string }
  /** How far back the cache goes: both closed lists say it, one blank row under the Items. */
  | { kind: "window" };

/** What the screen draws for one frame: the active list, and the tab counts. */
interface Model {
  /** The active tab's list, top to bottom. */
  rows: RepoRow[];
  /** Each tab's count of the list it shows, or null while nothing is cached to count. */
  counts: Record<ListTab, number> | null;
  /** When the listing was fetched; null when nothing has. */
  fetchedAt: Date | null;
}

/** What the Repository view needs: what every screen needs, the repository it shows, and the Item
 * page `enter` and `l` push on a focused row. */
export interface RepoDeps extends ScreenDeps {
  /** The Tracked Repository, as the Allowlist spells it. */
  repo: string;
  item: ItemOpener;
  /** This view fills the one repository the store has never fetched: it asks the poller, which
   * starts the fetch off this frame's turn. */
  poller: RefreshPoller;
}

/** One tab's list as the cache holds it now. */
function rowsOf(value: RepoItems, tab: ListTab, list: List): ItemRow[] {
  if (tab === "prs") return list === "open" ? value.openPRs.map((pr) => ({ item: pr, pr })) : value.closedPRsLast30Days.map((item) => ({ item, pr: null }));
  return list === "open" ? value.openIssues.map((item) => ({ item, pr: null })) : value.closedLast30Days.map((item) => ({ item, pr: null }));
}

/** How many Items one tab's list holds. */
function countOf(value: RepoItems, tab: ListTab, list: List): number {
  return rowsOf(value, tab, list).length;
}

/** What a tab's list says when it is empty: the words from src/repo.ts. */
function emptyOf(tab: ListTab, list: List): string {
  if (tab === "prs") return list === "open" ? NO_OPEN_PRS : NO_CLOSED_PRS;
  return list === "open" ? NO_OPEN_ISSUES : NO_CLOSED_ISSUES;
}

/** A tab's label: its name, the list it shows, and how many Items that list holds. */
function labelOf(tab: ListTab, list: List, count: number | null): string {
  return `${TAB_NAME[tab]} · ${list}${count === null ? "" : ` · ${count}`}`;
}

/** The lines that stand under a tab's Items: the poller's failure, then what an empty list says —
 * src/repo.ts's words — then, one blank row below both, how far back the closed window goes. What
 * they say, as data, is recorded to `log` when the screen is writing a Debug comment. */
function drawUnder(row: Exclude<RepoRow, { kind: "item" }>, frame: Frame, list: Rect, y: number, log?: PaneSink): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  if (row.kind === "error") {
    if (inside(list, y)) {
      text(frame, list.x, y, `could not refresh: ${row.error}`, styles.style({ fg: palette().tone.bad }), list);
      log?.line(["e", row.error]);
    }
  } else if (row.kind === "empty") {
    wrap(row.message, list.columns).forEach((line, i) => {
      if (!inside(list, y + i)) return;
      text(frame, list.x, y + i, line, muted, list);
      log?.line(line);
    });
  } else {
    // The closed window's line: a blank row, then the words, each recorded where it landed.
    if (inside(list, y)) log?.line("");
    if (inside(list, y + 1)) {
      text(frame, list.x, y + 1, CLOSED_WINDOW, muted, list);
      log?.line(CLOSED_WINDOW);
    }
  }
}

/** What the Repository view tells the list skeleton: every Item of a tab's list is a stop, and the
 * lines under them are drawn and scrolled past, never focused. A tab's list opens on its first Item,
 * and `gg` and `G` go to the ends of the Items. `tab` is the panes' key here, as it is on Home. */
const SPEC: Omit<ListSpec<RepoRow>, "beside"> = {
  // An Item is two rows, a wrapped empty message as many as it takes, and the closed window's line
  // carries a blank row over it.
  height: (row, columns) =>
    row.kind === "item" ? ITEM_ROWS : row.kind === "empty" ? wrap(row.message, columns).length : row.kind === "window" ? 2 : 1,
  stop: (row) => row.kind === "item",
  start: () => 0,
  end: (stops) => Math.max(0, stops.length - 1),
  draw: (row, frame, list, y, focused, now, log) => {
    if (row.kind === "item") drawItem(frame, list, row.row, y, focused, now, row.pinned, log);
    else drawUnder(row, frame, list, y, log);
  },
  tabFocus: true,
};

export function repoScreen(deps: RepoDeps): Screen {
  const state = {
    /** The tab on screen: the view opens on Code. Each list tab keeps its own open or closed list. */
    tab: "code" as Tab,
    list: { prs: "open", issues: "open" } as Record<ListTab, List>,
    /** Whether `R`'s reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** What `x` asks in the footer while it waits for `y`; null when it asks nothing. */
    confirm: null as string | null,
  };
  /** Whether the repository has already been asked for: one nothing has fetched is asked once. */
  let asked = false;
  /** Whether the Allowlist holds this repository: one outside it is never fetched, and says so. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  const lines = markdownLines();
  /** What the last draw put on screen, as a Debug comment's file writes it: the panes and the rows in
   * them, recorded as they were drawn. */
  const log = paneLog();
  /** The Code tab's README pane, drawn from the cache at once and read from GitHub in background. */
  const code = createCodeTab({
    store: deps.store,
    repo: deps.repo,
    poller: deps.poller,
    clock: deps.clock,
    open: deps.open,
    redraw: deps.redraw,
    githubTransport: deps.githubTransport,
  });
  const unwatch = deps.poller.watchDefaultBranch(deps.repo, (check) => code.checked(check));

  const pane = createListScreen<RepoRow>(
    {
      ...SPEC,
      // `gp` and `gi` show a tab, as the numbers do: the `g` chord every screen shares, with each
      // tab's own letter behind it, as the Item page's `go`/`gh`/`gd` are.
      second: (key) => {
        if (key.ctrl || key.alt) return false;
        if (key.text === "p") return showTab("prs");
        if (key.text === "i") return showTab("issues");
        return false;
      },
      beside: (frame, box, stop, now, view, focused, sink) => {
        drawPreview(frame, box, previewSubject(deps.store, stop?.kind === "item" ? stop.row : null), now, lines, view, focused, sink);
        return true;
      },
    },
    deps,
  );

  /** The Links list `L` opens over the Preview. */
  const links = createLinksOverlay({
    store: deps.store,
    open: deps.open,
    item: deps.item,
  });

  /** The Labels list `t` opens over the Preview. */
  const labels = createLabelsOverlay();

  /** The Item the keys are on, as the Preview and the two lists need it: the lines under a tab's
   * Items are drawn and scrolled past, never focused. */
  const itemOf = (stop: RepoRow | null): Item | null => (stop?.kind === "item" ? stop.row.item : null);

  /** Every row one list tab draws now, from the store and the poller as they stand. */
  function modelOf(tab: ListTab): Model {
    const cached = deps.store.getRepo(deps.repo);
    const error = deps.poller.status().repos.find((each) => each.repo === deps.repo)?.lastError ?? null;
    if (!cached) {
      // Untracking forgot the listing, and a repository outside the Allowlist is never fetched
      // again: the list says so instead of waiting for rows that will never come. A fetch that
      // failed before anything landed says why, as it does over rows.
      const rows: RepoRow[] = [];
      if (error) rows.push({ kind: "error", error });
      if (!isTracked()) rows.push({ kind: "empty", message: NOT_TRACKED });
      return { rows, counts: null, fetchedAt: null };
    }
    const value = cached.value;
    const shown = state.list[tab];
    const items = rowsOf(value, tab, shown);
    // Only an Issue is pinned, and the pin is this list's mark: Home names its Pinned Issues with a
    // label instead, so nothing else draws it.
    const isPinned = (row: ItemRow): boolean => row.item.kind === "issue" && deps.store.isPinned(deps.repo, row.item.number);
    const rows: RepoRow[] = items.map((row) => ({ kind: "item", row, pinned: isPinned(row) }) as const);
    if (error) rows.push({ kind: "error", error });
    if (!items.length) rows.push({ kind: "empty", message: emptyOf(tab, shown) });
    if (shown === "closed") rows.push({ kind: "window" });
    return {
      rows,
      counts: countsOf(value),
      fetchedAt: cached.fetchedAt,
    };
  }

  /** What a list tab's keys act on: the model it draws and the focused Item's row and Item. */
  function listView(tab: ListTab): { model: Model; focused: ItemRow | null; item: Item | null } {
    const model = modelOf(tab);
    const stop = pane.focusedStop(model.rows).stop;
    return {
      model,
      focused: stop?.kind === "item" ? stop.row : null,
      item: itemOf(stop),
    };
  }

  /** The tab counts and fetching time from the listing the cache holds, for any tab. */
  function countsOf(value: RepoItems): Record<ListTab, number> {
    return { prs: countOf(value, "prs", state.list.prs), issues: countOf(value, "issues", state.list.issues) };
  }

  /** What the tabs and the corner need from the cached listing, whether or not a list is drawn. */
  function summaryOf(): { counts: Record<ListTab, number> | null; fetchedAt: Date | null } {
    const cached = deps.store.getRepo(deps.repo);
    return cached === null ? { counts: null, fetchedAt: null } : { counts: countsOf(cached.value), fetchedAt: cached.fetchedAt };
  }

  /** Asks the poller for the repository, once, when nothing has fetched it yet: the poller starts
   * the fetch in a later turn, so the frame that noticed it is drawn first. */
  function fetchMissing(fetchedAt: Date | null): void {
    if (fetchedAt !== null || asked || !isTracked()) return;
    asked = true;
    deps.poller.refreshMissing([deps.repo], () => deps.redraw());
  }

  /** Draws the repository's body and says how old the listing it drew is. */
  function draw(frame: Frame, body: Rect): string | null {
    const now = deps.clock();
    log.clear();
    // The tab row spans the body; what is under it is the Code pane, or the list and Preview.
    const [tabs, under] = split(body, "rows", [TABS_ROWS, -1]) as [Rect, Rect];

    if (state.tab === "code") {
      const summary = summaryOf();
      fetchMissing(summary.fetchedAt);
      drawTabs(frame, tabs, summary.counts);
      code.draw(frame, under, log);
      const corner = isTracked() ? cornerText(deps.poller.status(), summary.fetchedAt, state.reloading, now) : null;
      const head = code.shownHead();
      return corner === null ? null : head === null ? corner : `${head.name} @ ${head.sha.slice(0, 7)} · ${corner}`;
    }

    const model = modelOf(state.tab);
    fetchMissing(model.fetchedAt);
    drawTabs(frame, tabs, model.counts);
    return drawList(frame, under, state.tab, model, now);
  }

  /** Draws a list tab's panes under the tab row and says how old the listing it drew is. */
  function drawList(frame: Frame, body: Rect, tab: ListTab, model: Model, now: number): string | null {
    const columns = listColumns(body);
    const list = columns.list;
    const preview = columns.preview;
    // A list (`L`, `t`) stands over the Preview, inside that pane's border, and takes the keys where
    // it draws: the box blanks a gap in the pane's own lines and never splices the pieces of its
    // border with the box's. A pane with no room for one whole entry leaves the panes the border that
    // marks them.
    const paneBox = preview ?? list;
    const item = itemOf(pane.focusedStop(model.rows).stop);
    const linksBoxed = links.box(frame, paneBox, item);
    const labelsBoxed = labels.box(frame, paneBox, item);
    // The pane names the list the tab on screen shows, in the same words the tab strip uses: `Open
    // PRs` over a `PRs · open` tab. Another tab, or the other list of this one, renames the pane.
    pane.draw(frame, { list, preview }, model.rows, now, `${LIST_NAME[state.list[tab]]} ${TAB_NAME[tab]}`, log);
    links.draw(frame, linksBoxed, log);
    labels.draw(frame, labelsBoxed, log);

    // A repository outside the Allowlist has nothing coming: the corner does not say loading.
    return isTracked() ? cornerText(deps.poller.status(), model.fetchedAt, state.reloading, now) : null;
  }

  /** The tab strip: each tab's number, name, list and count, the active one inverse, drawn as the
   * Item page draws its tabs. */
  function drawTabs(frame: Frame, strip: Rect, counts: Record<ListTab, number> | null): void {
    drawTabRow(
      frame,
      strip,
      TABS.map((tab) =>
        tab === "code" ? TAB_NAME[tab] : labelOf(tab, state.list[tab], counts ? counts[tab] : null),
      ),
      TABS.indexOf(state.tab),
    );
  }

  /** Reloads this repository, saying so in the corner until it lands. On Code the default branch is
   * read again along with the repository. */
  async function reload(): Promise<void> {
    state.reloading = true;
    deps.redraw();
    await Promise.all([deps.poller.refreshRepo(deps.repo), ...(state.tab === "code" ? [code.refresh()] : [])]);
    state.reloading = false;
    deps.redraw();
  }

  /** Shows a tab. A list tab starts from its top; Code keeps the README's scroll across visits. */
  function showTab(tab: Tab): true {
    state.tab = tab;
    if (tab !== "code") {
      pane.reset();
      // The divider is not drawn on a list tab, so a drag it held ends when the tab changes.
      code.endDrag();
    }
    return true;
  }

  /** Applies the screen's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const alone = input.alone;

    // The untrack prompt holds every key: `y` untracks and goes back, anything else cancels.
    if (state.confirm !== null) {
      state.confirm = null;
      if (!(plain && input.text === "y" && alone)) return true;
      untrack(deps.store, deps.repo);
      return { kind: "pop" };
    }

    const tab = state.tab;
    // A list `L` or `t` opened stays on the Item it was opened on, and closes as soon as the keys
    // leave it. It holds this screen's keys while it stands over the focused Item, as it does on
    // Home: the keys that would leave the screen close it instead.
    const list = tab === "code" ? null : listView(tab);
    if (list !== null) {
      links.sync(list.item);
      labels.sync(list.item);
      if (links.isOpen() && list.item) return links.key(input, frame, list.item);
      if (labels.isOpen() && list.item) return labels.key(input, frame, list.item);
    }

    if (tab === "code") {
      const step = code.key(input, frame, showTab);
      if (step !== false) return step;
    } else if (list !== null) {
      if (plain && input.text === "c") {
        state.list[tab] = state.list[tab] === "open" ? "closed" : "open";
        pane.move(0);
        return true;
      }
      // The keys every list answers: one Item, half a page, the focused Item's page or link.
      const step = pane.key(input, frame, list.model.rows, list.focused);
      if (step !== false) return step;
      // `L` and `t` open the focused Item's Links and Labels lists over the Preview, as they do on
      // Home and on the Item page: an Item with none to list opens nothing.
      if (plain && input.text === "L" && alone && list.item) return links.open(list.item);
      if (plain && input.text === "t" && alone && list.item) return labels.open(list.item);
      if (plain && input.text === "p" && alone) {
        const item = list.focused?.item;
        if (!item || item.kind !== "issue") return false;
        if (!togglePin(deps.store, item.repo, item.number)) return false;
        deps.redraw();
        return true;
      }
    }

    // The keys this screen answers on every tab come after each tab's own keys: its chord sees
    // them, so a tab switch and every screen key forget a half-typed `g`.
    if (plain && input.text === "1") return showTab("code");
    if (plain && input.text === "2") return showTab("prs");
    if (plain && input.text === "3") return showTab("issues");
    if (plain && input.text === "R" && alone) {
      void reload();
      return true;
    }
    if (plain && input.text === "x" && alone) {
      // What it would lose is the store's and the front end's to count; a front end with no
      // records of its own has only the Pinned Issues to lose.
      state.confirm = untrackPrompt(deps.store, deps.repo);
      return true;
    }
    return false;
  }

  /** This screen's keys, grouped as the keymap groups them: the ones every screen answers, then the
   * Repository view's own, as the tab on screen takes them. */
  const help = (): readonly HelpSection[] => {
    if (state.tab === "code") {
      const wide = code.wide();
      const focused = code.filesFocused();
      return [
        {
          name: EVERYWHERE,
          entries: [
            ["j k, ↑ ↓", focused ? "move in the tree" : "scroll the README"],
            ["d u, ctrl-d ctrl-u", "half a page"],
            ["gg / G", focused ? "first / last row" : "first line / last line"],
            ["/", "open Search"],
            ["R", "reload the default branch and this repository"],
            ["?", "this help (? or esc closes it)"],
            ["q h esc", "back"],
            ["ctrl-c", "quit"],
          ],
        },
        {
          name: "Repository view",
          entries: [
            ["1 2 3, gp gi", "Code / PRs / Issues"],
            ...(focused
              ? []
              : ([
                  ["w", "wrap the README's code, or cut it"],
                  ["← →", "step the README's code sideways"],
                ] as HelpEntry[])),
            ["x", "untrack this repository"],
            ["o", "open the README on GitHub"],
            ["y", "copy the README's link"],
          ] as HelpEntry[],
        },
        ...(wide
          ? [
              {
                name: "Code",
                entries: [
                  ...(code.filesShown()
                    ? [["tab / shift+tab", "switch between the Files pane and the README"]] as HelpEntry[]
                    : []),
                  ["F", "show or hide the Files pane (remembered)"],
                  ["gf", "focus the Files tree, showing it when hidden"],
                  ["go / gd", "focus the README"],
                  ...(code.filesShown() ? [["< > =", "narrow, widen or reset the left column"]] as HelpEntry[] : []),
                ] as HelpEntry[],
              },
            ]
          : []),
        ...(focused
          ? [
              {
                name: "Code, Files focused",
                entries: [
                  ["space", "fold or unfold the folder"],
                  ["l", "unfold the folder"],
                  ["h", "close an open folder, or go to the folder that holds the row"],
                ] as HelpEntry[],
              },
            ]
          : []),
      ];
    }
    return [
      {
        name: EVERYWHERE,
        entries: [
          ["j k, ↑ ↓", "move between Items"],
          ["d u, ctrl-d ctrl-u", "half a page"],
          ["gg / G", "first Item / last Item"],
          ["/", "open Search"],
          ["R", "reload this repository"],
          ["?", "this help (? or esc closes it)"],
          ["q h esc", "back"],
          ["ctrl-c", "quit"],
        ],
      },
      {
        name: "Repository view",
        entries: [
          ["enter l", "open the Item"],
          ["1 2 3, gp gi", "Code / PRs / Issues"],
          ...(pane.previewDrawn() ? [["tab / shift+tab", "switch to the Preview and back"] as HelpEntry] : []),
          ["c", "open or closed, this tab only"],
          ["L t", "open Links or Labels list"],
          ...(pane.previewDrawn() ? [["J K, D U", "scroll the Preview"] as HelpEntry] : []),
          ...(pane.previewDrawn() ? [["w", "wrap the Preview's code, or cut it"] as HelpEntry] : []),
          ...(pane.previewDrawn() ? [["← →", "step the Preview's code sideways"] as HelpEntry] : []),
          ["p", "pin or unpin the Issue"],
          ["x", "untrack this repository"],
          ["o", "open on GitHub"],
          ["y", "copy the link"],
        ],
      },
      ...links.help(),
      ...labels.help(),
    ];
  };

  return {
    // The segments this screen adds: the app already has Home's on the trail.
    breadcrumb: () => [deps.repo],
    draw,
    key,
    wantsMouse: () => state.tab === "code" && code.wantsMouse(),
    stop: () => unwatch(),
    // While `x` waits for its answer the footer is the question and nothing else: this screen says
    // the whole footer, so the app appends none of its keys to it.
    hints: () => (state.tab === "code" ? codeKeysLine(code) : keysLine(pane.previewDrawn(), pane.focus())),
    footer: () => state.confirm ?? labels.footer() ?? links.footer(),
    // What a Debug comment writes of this screen: the repository it is and the fields that differ
    // from the defaults it opens on, then the panes the last draw put on screen — the list and the
    // Preview beside it, with the rows that landed in them.
    encode: () => {
      const tab = state.tab;
      const list = tab === "code" ? "open" : state.list[tab];
      return {
        stack: {
          s: "repo",
          r: deps.repo,
          ...(tab === "code" ? {} : { tab }),
          ...(list === "open" ? {} : { list }),
          ...(tab === "code" || pane.focus() === "list" ? {} : { f: pane.focus() }),
        },
        panes: log.panes(),
      };
    },
    helpTitle: () => "Keys on the Repository view",
    help,
  };
}
