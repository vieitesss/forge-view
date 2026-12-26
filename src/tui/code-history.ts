// The Repository view's Code tab History pane: the default branch's commits newest first, drawn
// over the Files pane in the left column. The first page is kept from the cache; this module owns
// which commit is loaded, where the cursor is and how far the list is scrolled.

import { text, truncate, widthOf, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { commitHistory } from "../commit-history.ts";
import { GHOST_AUTHOR, RateLimited, type GhTransport, type HistoryCommit } from "../github/index.ts";
import { ago } from "../home.ts";
import type { Store } from "../store/index.ts";
import { drawPane, drawPaneMarks, drawWord, paneTitleWords, type TabTitle } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { clamp } from "./file-tree.ts";
import { clampListTop } from "./item-list.ts";
import { movedTo, pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import type { RefreshPoller } from "./screen.ts";

/** The History pane's title on the Code tab, as `F` is Files. */
export const HISTORY_TITLE: TabTitle = { number: "H", words: "History" };

const LOADING = "loading…";
const SUBJECT_MIN = 20;
const NEAR_END = 10;

/** What the History pane reads: the cache and the transport and clock its reads run through. */
interface CodeHistoryDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

/** One commit's page as the pane holds it: the commits, the next page's cursor, and the cursor. */
interface LoadedHistory {
  sha: string;
  commits: HistoryCommit[];
  nextCursor: string | null;
  cursor: number;
  top: number;
  page: number;
}

/** The History pane's read state: the page on screen, the read on its way and any failure. */
interface CodeHistory {
  /** Reads the cache for the head on screen and starts the first page when `ready`: the README
   * has settled, its tree is on hand or has failed, and no head read is in flight. */
  sync(headSha: string | null, ready: boolean): void;
  /** Reads the first page of `sha` after its tree, unless the cache already holds it. */
  readAfterTree(sha: string): void;
  /** Retries a failed first page read for `sha`. */
  retry(sha: string): void;
  /** Drops the list when the repository has no commits or is no longer tracked. */
  clear(): void;
  /** Draws the pane, or the word that stands in its place while the page has none. The commit whose
   * Diff is open keeps a mark band on its row while the History is unfocused. */
  draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused?: boolean, activeOid?: string | null): void;
  /** Applies the commit list's keys. False when it is not one of them. */
  key(input: Key): boolean;
  /** The commit under the cursor, when a page is loaded. */
  commit(): HistoryCommit | null;
  /** `gg`: the cursor to the first row. */
  top(): true;
  /** The URL of the commit under the cursor, when a page is loaded. */
  url(): string | null;
}

export function createCodeHistory(deps: CodeHistoryDeps): CodeHistory {
  let loaded: LoadedHistory | null = null;
  let generation = 0;
  let reading: string | null = null;
  let wanted: string | null = null;
  let failedFor: string | null = null;
  let failedMessage: string | null = null;
  let nextReading: { at: LoadedHistory; cursor: string } | null = null;
  let nextFailed: { sha: string; cursor: string; message: string | null } | null = null;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  function adopt(page: { sha: string; commits: HistoryCommit[]; nextCursor: string | null }): void {
    const before = loaded;
    let cursor = 0;
    let top = 0;
    if (before !== null) {
      const old = before.commits[before.cursor];
      const same = old === undefined ? -1 : page.commits.findIndex((commit) => commit.oid === old.oid);
      cursor = same >= 0 ? same : clamp(before.cursor, Math.max(0, page.commits.length - 1));
      top = Math.max(0, before.top + cursor - before.cursor);
    }
    loaded = {
      sha: page.sha,
      commits: page.commits,
      nextCursor: page.nextCursor,
      cursor,
      top,
      page: before?.page ?? 1,
    };
    nextReading = null;
    nextFailed = null;
  }

  function sync(headSha: string | null, ready: boolean): void {
    if (headSha === null || !isTracked()) return;
    wanted = headSha;
    if (loaded?.sha === headSha) return;
    const cached = deps.store.getCommitHistory(deps.repo);
    if (cached !== null && loaded?.sha !== cached.value.sha) adopt(cached.value);
    if (loaded?.sha === headSha || reading === headSha) return;
    if (ready && failedFor !== headSha) void startRead(headSha);
  }

  async function startRead(sha: string): Promise<void> {
    if (deps.poller.status().backedOffUntil !== null) {
      if (failedFor !== sha) {
        failedFor = sha;
        failedMessage = null;
      }
      return;
    }
    const mine = ++generation;
    reading = sha;
    failedFor = null;
    failedMessage = null;
    try {
      const page = await commitHistory(
        deps.store,
        deps.repo,
        sha,
        null,
        deps.githubTransport,
        deps.clock,
        () => mine === generation && wanted === sha && isTracked(),
      );
      if (mine !== generation || wanted !== sha || page === null) return;
      adopt(page);
    } catch (failure) {
      if (mine !== generation || wanted !== sha) return;
      const message = failure instanceof Error ? failure.message : String(failure);
      if (failure instanceof RateLimited) deps.poller.backOff(failure);
      failedFor = sha;
      failedMessage = message;
    } finally {
      if (mine === generation) {
        reading = null;
        deps.redraw();
      }
    }
  }

  function hasNextFailure(at: LoadedHistory): boolean {
    return nextFailed !== null && nextFailed.sha === at.sha && nextFailed.cursor === at.nextCursor;
  }

  function startNext(at: LoadedHistory): void {
    if (at.nextCursor === null || nextReading !== null) return;
    if (wanted !== at.sha || !isTracked()) return;
    const cursor = at.nextCursor;
    if (deps.poller.status().backedOffUntil !== null) {
      nextFailed = { sha: at.sha, cursor, message: null };
      return;
    }
    const readingNext = { at, cursor };
    nextReading = readingNext;
    nextFailed = null;
    void loadNext(at, cursor, readingNext);
  }

  async function loadNext(at: LoadedHistory, cursor: string, readingNext: { at: LoadedHistory; cursor: string }): Promise<void> {
    try {
      const page = await commitHistory(
        deps.store,
        deps.repo,
        at.sha,
        cursor,
        deps.githubTransport,
        deps.clock,
        () => loaded === at && wanted === at.sha && at.nextCursor === cursor && isTracked(),
      );
      if (loaded !== at || wanted !== at.sha || at.nextCursor !== cursor || page === null) return;
      at.commits = [...at.commits, ...page.commits];
      at.nextCursor = page.nextCursor;
      nextFailed = null;
    } catch (failure) {
      if (loaded !== at || wanted !== at.sha || at.nextCursor !== cursor) return;
      const message = failure instanceof Error ? failure.message : String(failure);
      if (failure instanceof RateLimited) deps.poller.backOff(failure);
      nextFailed = { sha: at.sha, cursor, message };
    } finally {
      if (nextReading === readingNext) nextReading = null;
      deps.redraw();
    }
  }

  function readAfterTree(sha: string): void {
    wanted = sha;
    if (!isTracked()) return;
    if (loaded?.sha === sha) {
      failedFor = null;
      failedMessage = null;
      if (nextFailed !== null && nextFailed.sha === sha && nextFailed.cursor === loaded.nextCursor && nextReading === null) {
        nextFailed = null;
        startNext(loaded);
      }
      return;
    }
    const cached = deps.store.getCommitHistory(deps.repo);
    if (cached !== null && cached.value.sha === sha) {
      adopt(cached.value);
      failedFor = null;
      failedMessage = null;
      return;
    }
    if (reading !== sha) void startRead(sha);
  }

  function retry(sha: string): void {
    if (loaded?.sha === sha) {
      if (hasNextFailure(loaded) && nextReading === null) {
        wanted = sha;
        nextFailed = null;
        startNext(loaded);
        deps.redraw();
        return;
      }
      if (failedFor !== sha) return;
      wanted = sha;
      failedFor = null;
      failedMessage = null;
      deps.redraw();
      return;
    }
    if (failedFor !== sha) return;
    wanted = sha;
    const cached = deps.store.getCommitHistory(deps.repo);
    if (cached !== null && cached.value.sha === sha) {
      adopt(cached.value);
      failedFor = null;
      failedMessage = null;
      deps.redraw();
      return;
    }
    if (reading !== sha) void startRead(sha);
  }

  function clear(): void {
    generation += 1;
    loaded = null;
    failedFor = null;
    failedMessage = null;
    reading = null;
    wanted = null;
    nextReading = null;
    nextFailed = null;
  }

  function key(input: Key): boolean {
    if (loaded === null || loaded.commits.length === 0) return false;
    const last = loaded.commits.length - 1;
    const moved = movedTo(loaded.cursor, loaded.page, input, last);
    if (moved === null) return false;
    loaded.cursor = moved === "last" ? last : moved;
    const at = loaded;
    if (at.nextCursor !== null && nextReading === null) {
      const failure = hasNextFailure(at);
      if (at.cursor === last && failure) {
        nextFailed = null;
        startNext(at);
      } else if (!failure && at.cursor >= at.commits.length - NEAR_END) {
        startNext(at);
      }
    }
    return true;
  }

  function top(): true {
    if (loaded !== null) {
      loaded.cursor = 0;
      loaded.top = 0;
    }
    return true;
  }

  function settle(page: LoadedHistory, height: number): void {
    page.page = pageOf(height);
    page.cursor = clamp(page.cursor, Math.max(0, page.commits.length - 1));
    page.top = clampListTop({ top: page.top, rows: height, total: page.commits.length }, page.cursor, 1);
  }

  /** Draws one commit's row: sha, subject cut to the room, author when room beside the subject
   * remains, and the age pinned to the right edge. */
  function drawCommit(frame: Frame, inner: Rect, commit: HistoryCommit, y: number, cursorHere: boolean, marked: boolean, now: number, log: PaneSink): void {
    const { styles, theme } = frame;
    const band = cursorHere ? { bg: palette().focusBg } : marked ? { bg: palette().markBg } : {};
    const paint = (input: Parameters<typeof styles.style>[0]): number => styles.style({ ...input, ...band });
    const row: Rect = { x: inner.x, y, columns: inner.columns, rows: 1 };
    if (cursorHere || marked) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), row);
    const age = ago(commit.committedDate, now);
    const ageX = inner.x + inner.columns - widthOf(age);
    const sha = commit.abbreviatedOid;
    text(frame, inner.x, y, sha, paint(theme.muted), row);
    const titleX = inner.x + widthOf(sha) + 2;
    const right = ageX - 1;
    const author = commit.author ?? GHOST_AUTHOR;
    const authorWidth = widthOf(author);
    const main = right - titleX;
    const showAuthor = main >= SUBJECT_MIN + 2 + authorWidth;
    const subjectRoom = Math.max(0, showAuthor ? main - authorWidth - 2 : main);
    const subject = truncate(commit.headline, subjectRoom);
    if (subjectRoom > 0) text(frame, titleX, y, subject, paint({}), row);
    let said = `${sha}  ${subject}`;
    if (showAuthor) {
      text(frame, right - authorWidth, y, author, paint(theme.muted), row);
      said += `  ${author}`;
    }
    if (ageX >= titleX) text(frame, ageX, y, age, paint(theme.muted), row);
    said += `  ${age}`;
    const whole = `${sha}  ${commit.headline}${showAuthor ? `  ${author}` : ""}  ${age}`;
    log.line(said, said === whole ? undefined : whole);
  }

  function draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused = false, activeOid: string | null = null): void {
    const border = paneTitleWords(HISTORY_TITLE);
    const roomy = box.columns >= 3 && box.rows >= 3;
    log.open("hist", box, roomy ? { bd: "s", t: border } : {});
    const inner = roomy ? drawPane(frame, box, { title: HISTORY_TITLE, focused }) : box;
    if (inner.rows <= 0 || inner.columns <= 0) return;
    if (baseWord !== null) return drawWord(frame, inner, baseWord, log);
    const failed = failedFor !== null && failedFor === wanted && failedMessage !== null;
    const failureWord = failed ? `could not load the history: ${failedMessage}` : null;
    if (loaded === null) {
      if (failureWord === null) drawWord(frame, inner, LOADING, log);
      else drawWord(frame, inner, failureWord, log, "bad");
      return;
    }
    const failure = failed && loaded.sha !== wanted ? failureWord : null;
    const nextFailedHere = loaded.nextCursor !== null && hasNextFailure(loaded);
    const nextLoading = loaded.nextCursor !== null && nextReading !== null && nextReading.at === loaded;
    const nextWord =
      loaded.nextCursor === null
        ? null
        : nextLoading || (nextFailedHere && nextFailed?.message === null)
          ? LOADING
          : nextFailedHere
            ? `could not load the history: ${nextFailed?.message}`
            : null;
    const bottom = failure ?? nextWord;
    const bad = failure !== null || (nextFailedHere && nextFailed?.message !== null);
    const rowsHeight = inner.rows - (bottom === null ? 0 : 1);
    if (rowsHeight > 0) {
      settle(loaded, rowsHeight);
      const now = deps.clock();
      const end = Math.min(loaded.commits.length, loaded.top + rowsHeight);
      for (let index = loaded.top; index < end; index += 1) {
        drawCommit(frame, inner, loaded.commits[index]!, inner.y + index - loaded.top, focused && index === loaded.cursor, activeOid === loaded.commits[index]!.oid, now, log);
      }
      log.at({ cur: loaded.cursor, ...(loaded.top > 0 ? { sc: loaded.top } : {}) });
      if (roomy) {
        drawPaneMarks(frame, box, {
          title: border,
          above: loaded.top,
          below: Math.max(0, loaded.commits.length - loaded.top - rowsHeight),
        });
      }
    }
    if (bottom !== null) {
      drawWord(frame, { x: inner.x, y: inner.y + rowsHeight, columns: inner.columns, rows: 1 }, bottom, log, bad ? "bad" : "muted");
    }
  }

  /** The commit under the cursor's GitHub page, when one is on screen. */
  function url(): string | null {
    return loaded?.commits[loaded.cursor]?.url ?? null;
  }

  /** The commit under the cursor, when a page is loaded. */
  function commit(): HistoryCommit | null {
    return loaded?.commits[loaded.cursor] ?? null;
  }

  return { sync, readAfterTree, retry, clear, draw, key, commit, top, url };
}
