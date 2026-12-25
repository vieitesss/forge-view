// The Repository view's Code tab History pane: the default branch's commits newest first, drawn
// over the Files pane in the left column. The first page is kept from the cache; this module owns
// which commit is loaded, where the cursor is and how far the list is scrolled.

import { text, truncate, widthOf, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { GHOST_AUTHOR, type GhTransport, type HistoryCommit } from "../github/index.ts";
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
  /** Reads the cache for the head on screen. */
  sync(headSha: string | null): void;
  /** Drops the list when the repository has no commits or is no longer tracked. */
  clear(): void;
  /** Draws the pane, or the word that stands in its place while the page has none. */
  draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused?: boolean): void;
  /** Applies the commit list's keys. False when it is not one of them. */
  key(input: Key): boolean;
  /** `gg`: the cursor to the first row. */
  top(): true;
}

export function createCodeHistory(deps: CodeHistoryDeps): CodeHistory {
  let loaded: LoadedHistory | null = null;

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
  }

  function sync(headSha: string | null): void {
    if (headSha === null || !isTracked() || loaded?.sha === headSha) return;
    const cached = deps.store.getCommitHistory(deps.repo);
    if (cached !== null && cached.value.sha === headSha) adopt(cached.value);
  }

  function clear(): void {
    loaded = null;
  }

  function key(input: Key): boolean {
    if (loaded === null || loaded.commits.length === 0) return false;
    const last = loaded.commits.length - 1;
    const moved = movedTo(loaded.cursor, loaded.page, input, last);
    if (moved === null) return false;
    loaded.cursor = moved === "last" ? last : moved;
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
  function drawCommit(frame: Frame, inner: Rect, commit: HistoryCommit, y: number, cursorHere: boolean, now: number, log: PaneSink): void {
    const { styles, theme } = frame;
    const band = cursorHere ? { bg: palette().focusBg } : {};
    const paint = (input: Parameters<typeof styles.style>[0]): number => styles.style({ ...input, ...band });
    const row: Rect = { x: inner.x, y, columns: inner.columns, rows: 1 };
    if (cursorHere) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), row);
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

  function draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused = false): void {
    const border = paneTitleWords(HISTORY_TITLE);
    const roomy = box.columns >= 3 && box.rows >= 3;
    log.open("hist", box, roomy ? { bd: "s", t: border } : {});
    const inner = roomy ? drawPane(frame, box, { title: HISTORY_TITLE, focused }) : box;
    if (inner.rows <= 0 || inner.columns <= 0) return;
    if (baseWord !== null) {
      drawWord(frame, inner, baseWord, log);
      return;
    }
    if (loaded === null) {
      drawWord(frame, inner, LOADING, log);
      return;
    }
    settle(loaded, inner.rows);
    const now = deps.clock();
    const end = Math.min(loaded.commits.length, loaded.top + inner.rows);
    for (let index = loaded.top; index < end; index += 1) {
      drawCommit(frame, inner, loaded.commits[index]!, inner.y + index - loaded.top, focused && index === loaded.cursor, now, log);
    }
    log.at({ cur: loaded.cursor, ...(loaded.top > 0 ? { sc: loaded.top } : {}) });
    if (roomy) {
      drawPaneMarks(frame, box, {
        title: border,
        above: loaded.top,
        below: Math.max(0, loaded.commits.length - loaded.top - inner.rows),
      });
    }
  }

  return { sync, clear, draw, key, top };
}
