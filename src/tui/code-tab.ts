// The Repository view's Code tab: the README of the default branch, drawn as Markdown in one pane
// from what the cache holds. The scrolling body is the Item page's Overview's, shared in
// scroll-body.ts.

import { text, wrap, type Frame, type Key, type Rect } from "tui";

import type { DefaultBranchHead, Readme } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { drawPane, drawPaneMarks } from "./chrome.ts";
import { gChord } from "./chord.ts";
import type { PaneSink } from "./encode.ts";
import { markdownLines } from "./markdown.ts";
import { drawMarkdownBody, keyOverview, type OverviewScroll } from "./scroll-body.ts";
import type { Intent } from "./screen.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

/** What the Code tab reads and writes: the store it caches in, and how it opens a link. */
export interface CodeDeps {
  store: Store;
  repo: string;
  open: (url: string) => void;
}

export interface CodeTab {
  draw(frame: Frame, box: Rect, log: PaneSink): void;
  key(input: Key, frame: Frame, showTab: (tab: "prs" | "issues") => boolean): boolean | Intent;
  /** The commit whose README is on screen, or null while none is. */
  shownHead(): DefaultBranchHead | null;
}

/** The one-line states, and the README that replaces them once a commit's README is on screen. */
type CodeView =
  | { kind: "loading" | "no-commits" | "untracked" }
  | { kind: "no-readme"; head: DefaultBranchHead }
  | { kind: "readme"; head: DefaultBranchHead; readme: Readme };

const LOADING = "loading…";
const NO_README = "This commit has no README.";
const NO_COMMITS = "This repository has no commits.";
const TOO_LARGE = "README is too large to show — press o to open it on GitHub.";

export function createCodeTab(deps: CodeDeps): CodeTab {
  const lines = markdownLines();
  const scroll: OverviewScroll = {
    top: 0,
    max: 0,
    page: 1,
    wrap: wrapOf(deps.store),
    left: 0,
    leftmost: 0,
  };
  const chord = gChord();
  let view: CodeView = { kind: "loading" };
  let cacheRead = false;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  /** Reads the cache once, on the first draw: the head's README if it was kept, else whatever the
   * cache says about the head, else loading. */
  function readCache(): void {
    cacheRead = true;
    if (!isTracked()) {
      view = { kind: "untracked" };
      return;
    }
    const head = deps.store.getDefaultBranchHead(deps.repo);
    if (head === null) {
      view = { kind: "loading" };
      return;
    }
    if (head.value === null) {
      view = { kind: "no-commits" };
      return;
    }
    const cached = deps.store.getReadme(deps.repo, head.value.sha);
    if (cached === null) {
      view = { kind: "loading" };
      return;
    }
    if (cached.value === null) {
      view = { kind: "no-readme", head: head.value };
      return;
    }
    view = { kind: "readme", head: head.value, readme: cached.value };
  }

  /** Keeps the body's wrapping in step with the store's shared setting, as the Preview does. */
  function syncWrap(): void {
    const wrap = wrapOf(deps.store);
    if (wrap === scroll.wrap) return;
    scroll.wrap = wrap;
    scroll.left = 0;
  }

  /** One line in the pane's place: loading, no README, no commits, untracked or the README too
   * large to inline. Wrapped to the pane and recorded as it is drawn. */
  function drawState(frame: Frame, pane: Rect, message: string, log: PaneSink): void {
    if (pane.rows <= 0 || pane.columns <= 0) return;
    const muted = frame.styles.style(frame.theme.muted);
    for (const [offset, line] of wrap(message, pane.columns).slice(0, pane.rows).entries()) {
      text(frame, pane.x, pane.y + offset, line, muted, pane);
      log.line(line);
    }
  }

  /** The README on screen, as its path for the pane's title: the pane has no README yet to name. */
  function titleOf(): string {
    return view.kind === "readme" ? view.readme.path : "Code";
  }

  /** The README's GitHub page, when one is on screen. */
  function urlOf(): string | null {
    return view.kind === "readme" ? view.readme.htmlUrl : null;
  }

  function draw(frame: Frame, box: Rect, log: PaneSink): void {
    if (!cacheRead) readCache();
    // An untracked repository is drawn as untracked at once, even if it left the Allowlist after
    // this view opened.
    if (!isTracked()) view = { kind: "untracked" };
    syncWrap();
    const title = titleOf();
    log.open("code", box, { bd: "s", t: title });
    const inner = drawPane(frame, box, { title, focused: true });

    if (view.kind === "readme" && view.readme.text !== null) {
      drawMarkdownBody(scroll, frame, inner, view.readme.text, lines, log);
      drawPaneMarks(frame, box, { title, above: scroll.top, below: scroll.max - scroll.top });
    } else {
      const message =
        view.kind === "readme"
          ? TOO_LARGE
          : view.kind === "no-readme"
            ? NO_README
            : view.kind === "no-commits"
              ? NO_COMMITS
              : view.kind === "untracked"
                ? "not tracked"
                : LOADING;
      drawState(frame, inner, message, log);
    }
  }

  function key(input: Key, frame: Frame, showTab: (tab: "prs" | "issues") => boolean): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const answer = chord.feed(input);
    if (answer === "held") return true;
    if (answer === "gg") {
      scroll.top = 0;
      return true;
    }
    if (answer === "second" && plain) {
      if (input.text === "p") return showTab("prs");
      if (input.text === "i") return showTab("issues");
    }
    if (keyOverview(scroll, input, rememberWrap)) return true;
    if (plain && input.alone) {
      const url = urlOf();
      if (input.text === "o" && url !== null) {
        deps.open(url);
        return true;
      }
      if (input.text === "y" && url !== null) {
        frame.copy(url);
        return { kind: "copied", url };
      }
    }
    return false;
  }

  return {
    draw,
    key,
    shownHead: () => (view.kind === "readme" || view.kind === "no-readme" ? view.head : null),
  };
}
