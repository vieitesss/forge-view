// Search as a screen: the reviewed overlay (src/tui/search-view.ts) drawn over the screen the owner
// pressed `/` on, holding the store, the poller and the browser the overlay itself cannot. It adds
// no breadcrumb — the trail stays the opener's — and every key it leaves alone is the app's to
// answer, so `q`, `h` and `?` work here as they do everywhere else.

import type { Frame, Key, Rect } from "tui";

import type { GhTransport } from "../github/index.ts";
import { search as find, type SearchGroups, type SearchIndex } from "../search.ts";
import { searchIndex } from "../search-index.ts";
import { togglePin, track, trackClone, untrack, untrackClone, untrackPrompt } from "../track.ts";
import { coverPanes, errorNotice, heldNotice, heldNoticeWords, noticeOf, type Notice } from "./chrome.ts";
import { paneLog } from "./encode.ts";
import { keyOf, type Mouse } from "./mouse.ts";
import { repoScreen } from "./repo-view.ts";
import type { HelpSection, HomePoller, Intent, ItemOpener, LocalBranchOpener, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";
import {
  EMPTY_SEARCH,
  draw as drawOverlay,
  footer as searchFooter,
  key as searchKey,
  mouse as searchMouse,
  recallQuery,
  searchLineCount,
  type SearchDrawn,
  type SearchIntent,
  type SearchRef,
  type SearchState,
} from "./search-view.ts";

/** What Search needs beyond every screen's deps: the gh its Track check runs through, the Item and
 * Local branch pages `enter` opens in its place, and the poller, because it opens a repository's
 * view, which fills one the store has never fetched, and holds the Local branches it indexes. */
export interface SearchDeps extends ScreenDeps {
  /** The transport the Track check runs through; the process's own by default. */
  githubTransport?: GhTransport;
  item: ItemOpener;
  localBranch: LocalBranchOpener;
  poller: HomePoller;
}

/** The keys, and what each does on Search, in the sections the keymap names. The ones every screen
 * answers are here too: with the results focused `/` goes back to the query, `?` opens this box and
 * `q` goes back to the screen Search was opened on. */
const HELP: readonly HelpSection[] = [
  {
    name: EVERYWHERE,
    entries: [
      ["/", "back to the query"],
      ["?", "this help (? or esc closes it)"],
      ["q", "back"],
      ["esc ctrl-c", "close Search"],
    ],
  },
  {
    name: "Search",
    entries: [
      ["letters", "type at the query's caret"],
      ["← →, alt-← alt-→", "move in the query, a character or a word at a time"],
      ["ctrl-← ctrl-→", "move it a word at a time"],
      ["home end, ctrl-a ctrl-e", "the query's start / end"],
      ["backspace delete", "delete before / at the caret"],
      ["ctrl-d alt-d, ctrl-k", "delete at the caret, a word after, to the end"],
      ["tab / shift+tab", "switch between the query and the results"],
      ["ctrl-n ctrl-p, ↓ ↑", "move in the results"],
      ["j k", "move in the results"],
      ["d u, ctrl-d ctrl-u", "half a page of results"],
      ["gg / G, ctrl-t ctrl-g", "first result / last result"],
      ["enter l", "open the result, or type the past query"],
      ["p", "pin or unpin the Issue"],
      ["x", "untrack the repository or the clone"],
      ["o", "open on GitHub"],
      ["y", "copy the link"],
      ["ctrl-u ctrl-w, alt-backspace", "clear the query / delete the word before the caret"],
      ["ctrl-r", "recall past queries, the latest first"],
      ["wheel", "move in the results"],
      ["click", "pick a result, or the query; a result again: open it"],
    ],
  },
];

/** The box the sketch draws Search in: at most 100 columns, and rows for the lines the query found —
 * never fewer than the sketch's 17, and never more than about 70% of the body, so the screen `/` was
 * pressed on still shows above and below it. A query with more rows than that scrolls, and the box's
 * bottom border counts what it scrolled past. */
const FEWEST_ROWS = 17;
const BODY_SHARE = 7;

function boxOf(body: Rect, lines: number): Rect {
  const columns = Math.min(100, Math.max(0, body.columns - 4));
  const most = Math.min(Math.max(0, body.rows - 2), Math.max(FEWEST_ROWS, Math.round((body.rows * BODY_SHARE) / 10)));
  // The query row, the rule under it and the box's two borders sit around the lines.
  const rows = Math.max(0, Math.min(most, Math.max(FEWEST_ROWS, lines + 4)));
  return { x: body.x + Math.floor((body.columns - columns) / 2), y: body.y + 1, columns, rows };
}

/**
 * Search over `under`, the screen `/` was pressed on: it draws that screen first and its own box on
 * top, and performs what the overlay's keys ask of the store, the poller, the browser and the app.
 */
export function searchScreen(deps: SearchDeps, under: Screen): Screen {
  let state: SearchState = { ...EMPTY_SEARCH };
  /** What `x` asked about — a repository or a clone — and the question the footer asks until it is
   * answered. */
  let asking: { kind: "repo" | "clone"; target: string; words: string } | null = null;
  /** A line for a Track still in flight, kept in the footer until the next key; timed notices are
   * the app's. */
  let held: Notice | null = null;
  /** Hands a timed notice to the app, dropping the held footer line it replaces. */
  const emitNotice = (notice: Notice): void => {
    held = null;
    deps.emitNotice?.(notice);
  };
  /** The repositories and clone paths `enter` has sent a Track for, until the answer lands: one
   * Track write per offer, however many times the owner presses it while GitHub is still checking. */
  const tracking = new Set<string>();
  /** The panes the overlay drew last frame, recorded for a Debug comment. */
  const log = paneLog();
  /** What the last draw put up, which is what the owner points at. */
  let drawn: SearchDrawn | null = null;
  /** The result the mouse's previous press was on, while nothing has come between. */
  let pressed: string | null = null;
  /** Whether Search left the stack, after which a Track that lands opens nothing. */
  let gone = false;
  /** Keeps a query a page opened from, without the spaces around it, for `ctrl-r`. */
  const remember = (repo: string, query = state.query): void => {
    deps.store.rememberQuery(query.trim(), repo);
  };

  /** The index this pass read the store into: `draw` builds it once, and the footer, the hints and
   * the keys that follow match the query against it, so a pass never builds it twice. */
  let index: SearchIndex | null = null;

  /** The past queries the last frame drew. When they change, every row under them has moved. */
  let shownPast = "";

  /** The groups the query finds now, over this pass's index: a new query is matched exactly, and a
   * keystroke that only changes the query needs no build. */
  const localBranches = () => (deps.poller.localStatus?.() ?? []).flatMap((status) => status.branches);
  const groups = (): SearchGroups => find((index ??= searchIndex(deps.store, localBranches())), state.query);

  /** A Tracked Repository's view: `replace`, so `esc` there returns to the screen Search opened on. */
  const repoView = (repo: string): Screen => repoScreen({ ...deps, repo });

  /** The GitHub page a row names: the cached Item's own URL, else GitHub's Item path, which
   * redirects a PR's number to the PR. */
  const urlOf = ({ repo, number }: SearchRef): string =>
    number === null
      ? `https://github.com/${repo}`
      : (deps.store.getItem(repo, number)?.value.item.url ?? `https://github.com/${repo}/issues/${number}`);

  /** Pins or unpins the Issue under the cursor, as Home's and the Repository view's `p` do. */
  function pin({ repo, number }: SearchRef): void {
    if (number === null) return;
    if (togglePin(deps.store, repo, number)) deps.redraw();
  }

  /** Tracks the name the offer names through src/track.ts: GitHub's check first,
   * then the Allowlist, and the poller asked for the listing the Repository view opens on. */
  async function trackRepo(repo: string): Promise<Intent | boolean> {
    if (tracking.has(repo)) return true;
    tracking.add(repo);
    // The query `enter` was pressed on: the owner may type on while GitHub is checking.
    const { query } = state;
    try {
      const result = await track(deps.store, repo, deps.githubTransport);
      if (result.status !== "tracked") {
        // src/track.ts's words for a Track GitHub would not make, in the popup for `NOTICE_MS`.
        emitNotice(errorNotice(deps.clock, result.message));
        return true;
      }
      void deps.poller.refreshRepo(result.repo);
      if (!gone) remember(result.repo, query);
      // One `enter` tracks and opens the view: the app applies this once the Track has landed.
      return { kind: "replace", screen: repoView(result.repo) };
    } finally {
      tracking.delete(repo);
    }
  }

  /** Tracks the clone at `path` through src/track.ts, its repository first when that is not on the
   * Allowlist; Search stays open and a notice names the clone and its repository. */
  async function trackCloneAt(path: string): Promise<boolean> {
    if (tracking.has(path)) return true;
    tracking.add(path);
    held = heldNotice(`Tracking clone ${path}`);
    deps.redraw();
    try {
      const result = await trackClone(deps.store, path, deps.githubTransport);
      if (result.status !== "tracked") {
        emitNotice(errorNotice(deps.clock, result.message));
        return true;
      }
      emitNotice(noticeOf(deps.clock, `Tracked clone ${result.path} in ${result.repo}`));
      void deps.poller.refreshRepo(result.repo);
      return true;
    } finally {
      tracking.delete(path);
    }
  }

  /** Untracks one Tracked Clone through src/track.ts, its refusal in the popup until its time is up. */
  async function untrackCloneAt(path: string): Promise<boolean> {
    const result = await untrackClone(deps.store, path);
    if (result.status !== "untracked") emitNotice(errorNotice(deps.clock, result.message));
    deps.redraw();
    return true;
  }

  /** Does what the overlay asked for, in the app's terms: a screen, the popup, or the store. */
  function apply(intent: SearchIntent, frame: Frame): boolean | Intent | Promise<Intent | boolean> {
    if ("close" in intent) return { kind: "pop" };
    // The Repository view takes Search's place, so `esc` there returns to Search's own opener.
    if ("openRepo" in intent) {
      remember(intent.openRepo);
      return { kind: "replace", screen: repoView(intent.openRepo) };
    }
    if ("openLocal" in intent) {
      const page = deps.localBranch(intent.openLocal.repo, intent.openLocal.branch);
      // The Local branch page takes Search's place too, so `esc` there returns to Search's opener;
      // a prunable worktree has no readable gitdir, so the app's opener returns null and nothing
      // opens, running no git in it.
      if (page === null) return false;
      remember(intent.openLocal.repo);
      return { kind: "replace", screen: page };
    }
    if ("open" in intent) {
      remember(intent.open.repo);
      // The Item page takes Search's place too, so `esc` there returns to Search's own opener.
      return { kind: "replace", screen: deps.item(intent.open.repo, intent.open.number) };
    }
    if ("track" in intent) return trackRepo(intent.track);
    if ("trackClone" in intent) return trackCloneAt(intent.trackClone);
    if ("trackedClone" in intent) {
      emitNotice(noticeOf(deps.clock, `Tracked clone ${intent.trackedClone}`));
      return true;
    }
    if ("pin" in intent) {
      pin(intent.pin);
      return true;
    }
    if ("untrack" in intent) {
      // What it would lose is the store's to count; a front end with no records of its own has only
      // the Pinned Issues to lose.
      asking = { kind: "repo", target: intent.untrack, words: untrackPrompt(deps.store, intent.untrack) };
      return true;
    }
    if ("untrackClone" in intent) {
      asking = {
        kind: "clone",
        target: intent.untrackClone,
        words: `Untrack clone ${intent.untrackClone}? Notes and files stay.`,
      };
      return true;
    }
    if ("browse" in intent) {
      deps.open(urlOf(intent.browse));
      return true;
    }
    if ("recall" in intent) {
      state = recallQuery(state, () => deps.store.queryHistory());
      return true;
    }
    const url = urlOf(intent.copy);
    frame.copy(url);
    return { kind: "copied", url };
  }

  /** One mouse report: a second click on a result is `enter` there. None answers or cancels the
   * question `x` asked. */
  function mouse(report: Mouse, frame: Frame): boolean | Intent | Promise<Intent | boolean> {
    const before = pressed;
    // A release, or a drag that wobbled, is part of the click before it.
    if (report.action !== "drag" && report.action !== "release") pressed = null;
    if (asking !== null || drawn === null) return false;
    const next = searchMouse(state, report, drawn, groups());
    if (next === null) return false;
    state = next.state;
    if (next.row !== null && next.row === before) return key(keyOf("enter"), frame);
    if (next.row !== null) pressed = next.row;
    return true;
  }

  /** Applies one key: the overlay's, and what it asks of the store, the browser or the app. */
  function key(input: Key, frame: Frame): boolean | Intent | Promise<Intent | boolean> {
    if (input.mouse !== undefined) return mouse(input.mouse, frame);
    pressed = null;
    // The held line says a Track is still in flight, and the next key puts it away; the app clears
    // its timed notice.
    held = null;
    const plain = !input.ctrl && !input.alt;
    // The untrack prompt holds every key: `y` untracks and stays, anything else cancels.
    if (asking !== null) {
      const asked = asking;
      asking = null;
      if (!(plain && input.text === "y" && input.alone)) return true;
      if (asked.kind === "clone") return untrackCloneAt(asked.target);
      untrack(deps.store, asked.target);
      // The repository's queries went with it: a walk under way still holds them, so it ends.
      state = { ...state, recall: null };
      deps.redraw();
      return true;
    }
    const next = searchKey(state, input, groups());
    state = next.state;
    if (next.intent !== null) return apply(next.intent, frame);
    // A key the overlay left alone is the app's to answer, as it is on every other screen: the
    // overlay says which key it used, so a field added to its state needs no edit here.
    return next.handled;
  }

  function draw(frame: Frame, body: Rect): string | null {
    // A pass builds the index once, here: the store may have changed since the last one — a
    // poller's write, a pin, an untrack — so the footer and the keys that follow this draw read
    // what this pass built, and the next draw builds it again.
    index = null;
    // The box stands over the screen `/` was pressed on and takes the keys from it: that screen's
    // panes draw as the ones without them, under the box, before it draws over them.
    coverPanes(frame);
    // A fresh picture every draw: the panes this frame puts on screen are what a Debug comment keeps.
    log.clear();
    // The screen `/` was pressed on stays behind Search: its own draw, then the box over it, and the
    // corner says how old what is behind the box is.
    const corner = under.draw(frame, body);
    const found = groups();
    const past = found.past.join("\n");
    // A cursor counts rows from the top, so it starts again rather than name another row.
    if (past !== shownPast) state = { ...state, cursor: null };
    shownPast = past;
    drawn = drawOverlay(frame, boxOf(body, searchLineCount(found)), body, state, found, deps.clock(), log);
    return corner;
  }

  return {
    // Search adds no segment: the trail is the opener's, and the box says the rest.
    breadcrumb: () => [],
    draw,
    key,
    // The sketch's whole footer, which the app draws as it wrote it and adds nothing to. While `x`
    // waits for its answer the footer is the question and nothing else; a held Track line stays
    // there, and a refused Track says why in the popup until its time is up or the next key.
    hints: () => searchFooter(state, groups()),
    footer: () => asking?.words ?? heldNoticeWords(held) ?? searchFooter(state, groups()),
    // What a Debug comment writes of this screen: its kind, the query and focus that differ from the
    // defaults Search opens on, a caret that is not at the query's end, and the panes last drawn.
    encode: () => ({
      stack: {
        s: "search",
        ...(state.query === "" ? {} : { q: state.query }),
        ...(state.caret === state.query.length ? {} : { caret: state.caret }),
        ...(state.focus === "query" ? {} : { f: state.focus }),
      },
      panes: log.panes(),
    }),
    forgetMouse: () => {
      pressed = null;
    },
    wantsMouse: () => true,
    stop: () => {
      gone = true;
    },
    helpTitle: () => "Keys on Search",
    help: () => HELP,
  };
}
