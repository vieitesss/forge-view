// PROTOTYPE, throwaway (GitHub issue #82). The three layouts of the Repository view, each a Screen of
// the app's own stack: A flat tabs, B Code and Items, C Overview. What they share is the keys every
// layout keeps (`shell`), never where anything stands.

import { split, text, widthOf, type Frame, type Key, type Rect } from "tui";

import type { Item } from "../../src/github/index.ts";
import { untrackPrompt } from "../../src/track.ts";
import { gChord } from "../../src/tui/chord.ts";
import { drawClosedTab, drawPane, drawPaneMarks, drawRail, drawTabRow, noticeOf, splitPanes, type TabTitle } from "../../src/tui/chrome.ts";
import { treeColumnsFor } from "../../src/tui/diff-view.ts";
import { NF } from "../../src/tui/icons.ts";
import { drawItem } from "../../src/tui/item-list.ts";
import { movedTo } from "../../src/tui/page.ts";
import { palette } from "../../src/tui/palette.ts";
import { PREVIEW_MIN_COLUMNS } from "../../src/tui/preview.ts";
import { repoScreen, type RepoDeps } from "../../src/tui/repo-view.ts";
import { everywhere, type HelpEntry, type Intent, type Screen } from "../../src/tui/screen.ts";
import { isWide } from "../../src/tui/wide-page.ts";
import { COMMITS, HEAD, ITEMS, REPO, URL } from "./data.ts";
import { allFolders, cornerOf, drawCommitRow, drawNode, filePane, historyPane, linkKeys, treePane, treeRows, type FilePane, type HistoryPane, type Pane, type TreePane } from "./panes.ts";

/** The second key of a `g` chord, the same in every layout: README, files, history, PRs, Issues. */
type Place = "r" | "f" | "h" | "p" | "i";
const PLACES = "rfhpi";
export const README = "README.md";
export const plainKey = (input: Key): boolean => !input.ctrl && !input.alt;
const press = (character: string): Key => ({ name: "char", text: character, base: character, event: "press", ctrl: false, alt: false, shift: false, alone: true });
export const rest = (rect: Rect, rows = 1): Rect => ({ ...rect, y: rect.y + rows, rows: Math.max(0, rect.rows - rows) });

/** What one layout says of itself, beyond the keys all three share. */
interface Shell {
  crumb: readonly string[];
  draw(frame: Frame, body: Rect): void;
  /** Today's PRs/Issues view while it is on screen: it takes its own keys, `c`, `L`, `x` and `tab` included. */
  items?(): Screen | null;
  /** The pane with the keys. */
  pane(): Pane;
  go(place: Place): boolean | Intent;
  /** What another letter after `g` does, for a layout that takes more than the five places. */
  second?(letter: string): boolean;
  wantsMouse?(): boolean;
  /** The layout's own keys, before the pane's. */
  own(input: Key, frame: Frame): boolean | Intent;
  hints(): string;
  help: readonly HelpEntry[];
}

/** A Screen over a layout: the `g` chords, `R`, `x`, the corner and the `?` box. */
export function shell(deps: RepoDeps, spec: Shell): Screen {
  const chord = gChord();
  let confirming = false;
  let reloading = false;
  const items = (): Screen | null => spec.items?.() ?? null;
  return {
    breadcrumb: () => spec.crumb,
    draw(frame, body) {
      spec.draw(frame, body);
      const fetchedAt = deps.store.getRepo(REPO)?.fetchedAt.getTime() ?? deps.clock();
      return reloading ? "reloading…" : cornerOf(deps, fetchedAt);
    },
    key(input, frame) {
      const plain = plainKey(input);
      if (confirming) {
        confirming = false;
        if (!(plain && input.text === "y")) return true;
        deps.store.untrack(REPO);
        return { kind: "pop" };
      }
      const listed = items();
      // A question or the Links list holds every key, as it does today.
      if (listed?.footer?.()) return listed.key(input, frame) as boolean | Intent;
      const fed = chord.feed(input);
      if (fed === "second" && plain && PLACES.includes(input.text)) return spec.go(input.text as Place);
      if (fed === "second" && plain && spec.second?.(input.text)) return true;
      const own = spec.own(input, frame);
      if (own !== false) return own;
      if (plain && input.text === "/") {
        deps.emitNotice?.(noticeOf(deps.clock, "Search is left out of this prototype"));
        return true;
      }
      if (listed) return listed.key(input, frame) as boolean | Intent;
      if (fed === "held") return true;
      if (fed === "gg") {
        spec.pane().top();
        return true;
      }
      const answer = spec.pane().key(input, frame);
      if (answer !== false) return answer;
      if (plain && input.text === "x") return (confirming = true);
      if (plain && input.text === "R") {
        reloading = true;
        void deps.poller.refreshRepo(REPO).then(() => {
          reloading = false;
          deps.redraw();
        });
        return true;
      }
      return false;
    },
    hints: spec.hints,
    wantsMouse: () => spec.wantsMouse?.() ?? false,
    footer: () => (confirming ? untrackPrompt(deps.store, REPO) : (items()?.footer?.() ?? null)),
    encode: () => ({ stack: { s: "prototype" }, panes: [] }),
    helpTitle: () => "Keys in this layout",
    help: () => [
      { name: "Everywhere", entries: everywhere("move, or scroll", "first / last", { reload: "reload" }) },
      { name: "This layout", entries: spec.help },
      ...(items()?.help().slice(1) ?? []),
    ],
  };
}

/** Today's view, as the app draws it, opened on one of its two tabs. */
export function itemsScreen(deps: RepoDeps, kind: Item["kind"]): Screen {
  const screen = repoScreen(deps);
  if (kind === "issue") void screen.key(press("2"), undefined as unknown as Frame);
  return screen;
}
const listOf = (screen: Screen): "open" | "closed" => (screen.encode().stack["list"] === "closed" ? "closed" : "open");
const countOf = (kind: Item["kind"], list: "open" | "closed"): number =>
  (kind === "pr" ? (list === "open" ? ITEMS.openPRs : ITEMS.closedPRsLast30Days) : list === "open" ? ITEMS.openIssues : ITEMS.closedLast30Days).length;

/** An Items tab's label, as today's view words its own. */
export const itemsLabel = (kind: Item["kind"], screen: Screen): string =>
  `${kind === "pr" ? "PRs" : "Issues"} · ${listOf(screen)} · ${countOf(kind, listOf(screen))}`;

/** The tree and the file it opens, as one full screen: side by side from 100 columns, as a list and its
 * Preview are, and one at a time under that. Tab 2 of layout A, and what layout C's Files box opens. */
function filesPane(deps: RepoDeps): Pane & { tree: TreePane; showTree(): void } {
  let opened: string | null = null;
  let inFile = false;
  const file = filePane(deps, README);
  const tree = treePane(deps, (path) => {
    opened = path;
    file.show(path);
    return (inFile = true);
  });
  return {
    tree,
    showTree: () => void (inFile = false),
    get hints() {
      return inFile ? `esc tree · ${file.hints}` : tree.hints;
    },
    top: () => (inFile ? file : tree).top(),
    draw(frame, rect) {
      if (rect.columns < PREVIEW_MIN_COLUMNS) {
        if (inFile) file.draw(frame, rect, true, file.path());
        else tree.draw(frame, rect, true, "Files");
        return;
      }
      const { first, second } = splitPanes(rect, [treeColumnsFor(rect.columns, null), -100]);
      tree.draw(frame, first, !inFile, "Files");
      if (opened !== null) file.draw(frame, second, inFile, opened);
      else text(frame, second.x + 1, second.y + 1, "enter on a file opens it here", frame.styles.style(frame.theme.muted), drawPane(frame, second, { title: "File", focused: false }));
    },
    key(input, frame) {
      if (input.name === "tab") {
        if (opened !== null) inFile = !inFile;
        return true;
      }
      if (inFile && (input.name === "escape" || (plainKey(input) && input.text === "h"))) {
        inFile = false;
        return true;
      }
      return (inFile ? file : tree).key(input, frame);
    },
  };
}

// ---- A. Flat tabs ----

type FlatTab = "readme" | "files" | "history" | "prs" | "issues";
const FLAT: readonly FlatTab[] = ["readme", "files", "history", "prs", "issues"];
const FLAT_PLACE: Record<Place, FlatTab> = { r: "readme", f: "files", h: "history", p: "prs", i: "issues" };

export function layoutA(deps: RepoDeps): Screen {
  let tab: FlatTab = "readme";
  const readme = filePane(deps, README);
  const files = filesPane(deps);
  const history = historyPane(deps);
  const prs = itemsScreen(deps, "pr");
  const issues = itemsScreen(deps, "issue");
  const items = (): Screen | null => (tab === "prs" ? prs : tab === "issues" ? issues : null);
  const pane = (): Pane => (tab === "files" ? files : tab === "history" ? history : readme);
  const go = (to: FlatTab): true => {
    tab = to;
    return true;
  };
  return shell(deps, {
    crumb: [REPO],
    items,
    pane,
    go: (place) => go(FLAT_PLACE[place]),
    draw(frame, body) {
      const listed = items();
      // Today's view draws its own two tabs on the first row; the five flat ones take that row over.
      if (listed) void listed.draw(frame, body);
      else pane().draw(frame, rest(body), true, tab === "readme" ? README : `${COMMITS.length} commits on main`);
      const strip: Rect = { ...body, rows: 1 };
      text(frame, strip.x, strip.y, " ".repeat(strip.columns), 0, strip);
      drawTabRow(frame, strip, ["README", "Files", "History", itemsLabel("pr", prs), itemsLabel("issue", issues)], FLAT.indexOf(tab));
    },
    own(input) {
      const to = plainKey(input) && /^[1-5]$/.test(input.text) ? FLAT[Number(input.text) - 1] : undefined;
      return to !== undefined && go(to);
    },
    hints: () => {
      const listed = items();
      return listed ? listed.hints().replace("1/2 gp/gi", "1-5 tabs") : `1-5 tabs · ${pane().hints}`;
    },
    help: [
      ["1 2 3 4 5", "README, Files, History, PRs, Issues"],
      ["gr gf gh gp gi", "the same tabs"],
      ["tab", "Files: the tree or the file; PRs and Issues: the list or the Preview"],
      ["enter l", "open the file, the commit's Diff or the Item"],
      ["w", "wrap code, or cut it at the edge"],
      ["x", "untrack this repository"],
      ["o / y", "open on GitHub / copy the link"],
    ],
  });
}

// ---- B. Code and Items ----

type CodePane = "files" | "main" | "history";
const CODE: readonly CodePane[] = ["files", "main", "history"];

export function layoutB(deps: RepoDeps): Screen {
  let onItems = false;
  let focus: CodePane = "main";
  let opened: string | null = null;
  let wide = true;
  const hidden = new Set<CodePane>();
  const listed = itemsScreen(deps, "pr");
  const main: FilePane = filePane(deps, README);
  const history: HistoryPane = historyPane(deps);
  const tree: TreePane = treePane(deps, (path) => {
    opened = path;
    main.show(path);
    focus = "main";
    return true;
  });
  const PANES: Record<CodePane, Pane> = { files: tree, main, history };
  const titleOf = (which: CodePane): TabTitle =>
    which === "files" ? { number: "gf", words: "Files" } : which === "history" ? { number: "gh", words: `History · ${COMMITS.length}` } : { number: "gr", words: opened === null ? README : `README · ${opened}` };
  const code = (to: CodePane): true => {
    onItems = false;
    hidden.delete(to);
    focus = to;
    return true;
  };
  const closeFile = (): void => {
    opened = null;
    main.show(README);
  };

  function drawCode(frame: Frame, body: Rect): void {
    wide = isWide(body.columns);
    if (!wide) {
      // One pane open at a time, and the others folded to their titles in place, as on the Item page.
      const rects = split(body, "rows", CODE.map((which) => (which === focus ? -1 : 1)));
      CODE.forEach((which, at) => {
        if (which === focus) PANES[which].draw(frame, rects[at]!, true, titleOf(which));
        else drawClosedTab(frame, rects[at]!, titleOf(which));
      });
      return;
    }
    const size = (which: CodePane, columns: number): number => (hidden.has(which) ? 1 : columns);
    const rects = split(body, "columns", [size("files", 32), -1, size("history", 46)], 1);
    CODE.forEach((which, at) => {
      if (hidden.has(which)) drawRail(frame, rects[at]!, [which === "files" ? "F" : "H"]);
      else PANES[which].draw(frame, rects[at]!, which === focus, titleOf(which));
    });
  }

  /** Two top tabs. The keys on them are the ones that open them: `1` and `2` stay PRs and Issues. */
  function drawTop(frame: Frame, strip: Rect): void {
    const { styles, theme } = frame;
    let x = strip.x;
    for (const [keys, words, on] of [["0", "Code", !onItems], ["1/2", `Items · ${ITEMS.openPRs.length} PRs · ${ITEMS.openIssues.length} Issues`, onItems]] as const) {
      const base = on ? { inverse: true } : theme.muted;
      text(frame, x, strip.y, ` ${keys} `, styles.style(on ? { inverse: true, bold: true } : { bold: true }), strip);
      text(frame, x + widthOf(keys) + 2, strip.y, `${words} `, styles.style(base), strip);
      x += widthOf(keys) + widthOf(words) + 5;
    }
  }

  const items = (kind: "1" | "2", frame: Frame): true => {
    onItems = true;
    void listed.key(press(kind), frame);
    return true;
  };
  return shell(deps, {
    crumb: [REPO],
    items: () => (onItems ? listed : null),
    pane: () => PANES[focus],
    go(place) {
      if (place === "p" || place === "i") return items(place === "p" ? "1" : "2", undefined as unknown as Frame);
      if (place === "r") closeFile();
      return code(place === "f" ? "files" : place === "h" ? "history" : "main");
    },
    draw(frame, body) {
      drawTop(frame, { ...body, rows: 1 });
      if (onItems) void listed.draw(frame, rest(body));
      else drawCode(frame, rest(body));
    },
    own(input, frame) {
      const plain = plainKey(input);
      if (plain && (input.text === "1" || input.text === "2")) return items(input.text, frame);
      if (plain && input.text === "0") {
        onItems = false;
        return true;
      }
      if (onItems) return false;
      if (input.name === "tab") {
        const drawn = CODE.filter((which) => !wide || !hidden.has(which));
        focus = drawn[(drawn.indexOf(focus) + (input.shift ? -1 : 1) + drawn.length) % drawn.length]!;
        return true;
      }
      if (wide && plain && (input.text === "F" || input.text === "H")) {
        const which = input.text === "F" ? "files" : "history";
        if (!hidden.delete(which)) hidden.add(which);
        if (hidden.has(focus)) focus = "main";
        return true;
      }
      // Leaving a file puts the README back, with the keys on the file's row in the tree.
      if (opened !== null && focus === "main" && (input.name === "escape" || (plain && input.text === "h"))) {
        closeFile();
        return hidden.has("files") ? true : code("files");
      }
      return false;
    },
    hints: () => (onItems ? `0 Code · ${listed.hints()}` : `${opened !== null && focus === "main" ? "esc tree · " : ""}tab next pane · 1/2 PRs/Issues · ${PANES[focus].hints}${wide ? " · F H hide" : ""}`),
    help: [
      ["0", "Code"],
      ["1 2, gp gi", "Items, on PRs or on Issues"],
      ["gr gf gh", "Code, on the README, the tree or the history"],
      ["tab / shift+tab", "Code: the next pane; Items: the list or the Preview"],
      ["F H", "hide or show the tree, the history (150 columns or wider)"],
      ["enter l", "open the file, the commit's Diff or the Item"],
      ["esc", "from a file: back to the tree, and the README"],
      ["w", "wrap code, or cut it at the edge"],
    ],
  });
}

// ---- C. Overview ----

type Box = "files" | "history" | "prs" | "issues";
const BOXES: readonly Box[] = ["files", "history", "prs", "issues"];
const BOX_PLACE: Record<Exclude<Place, "r">, Box> = { f: "files", h: "history", p: "prs", i: "issues" };

export function layoutC(deps: RepoDeps): Screen {
  let inside = false;
  let box: Box = "files";
  const cursor: Record<Box, number> = { files: 0, history: 0, prs: 0, issues: 0 };
  /** How many rows of each box the last draw had room for: the keys never go past them. */
  const shown: Record<Box, number> = { files: 1, history: 1, prs: 1, issues: 1 };
  const readme = filePane(deps, README);
  const files = filesPane(deps);
  const history = historyPane(deps);
  const folders = allFolders();
  const roots = treeRows(folders);
  const TITLE: Record<Box, TabTitle> = {
    files: { number: "gf", words: "Files" },
    history: { number: "gh", words: `History · ${COMMITS.length}` },
    prs: { number: "1", words: `PRs · open · ${ITEMS.openPRs.length}` },
    issues: { number: "2", words: `Issues · open · ${ITEMS.openIssues.length}` },
  };
  const totals: Record<Box, number> = { files: roots.length, history: COMMITS.length, prs: ITEMS.openPRs.length, issues: ITEMS.openIssues.length };

  /** A full list, tree or history as a Screen over the Overview, so `esc` comes back to it as it was. */
  const full = (which: Box, at: number | null): Intent => {
    if (which === "files" || which === "history") {
      const pane = which === "files" ? files : history;
      if (which === "files") files.showTree();
      if (at !== null && which === "files") files.tree.reveal(roots[at]!.path);
      if (at !== null && which === "history") history.focusOn(at);
      const words = which === "files" ? "Files" : "History";
      return {
        kind: "push",
        screen: shell(deps, {
          crumb: [REPO, words],
          pane: () => pane,
          go: () => true,
          own: () => false,
          draw: (frame, body) => pane.draw(frame, body, true, which === "files" ? "Files" : `${COMMITS.length} commits on main`),
          hints: () => pane.hints,
          help: [["enter l", "open"], ["esc", "back to the Overview"], ["o / y", "open on GitHub / copy the link"]],
        }),
      };
    }
    const screen = itemsScreen(deps, which === "prs" ? "pr" : "issue");
    for (let i = 0; i < (at ?? 0); i += 1) void screen.key(press("j"), undefined as unknown as Frame);
    return { kind: "push", screen: { ...screen, breadcrumb: () => [REPO, screen.encode().stack["tab"] === "issues" ? "Issues" : "PRs"] } };
  };

  function drawBox(frame: Frame, rect: Rect, which: Box): void {
    const title = TITLE[which];
    const here = inside && which === box;
    const inner = drawPane(frame, rect, { title: `${title.number} ${title.words}`, hint: title.number, focused: here });
    shown[which] = Math.max(1, Math.min(totals[which], inner.rows));
    cursor[which] = Math.min(cursor[which], shown[which] - 1);
    for (let at = 0; at < Math.min(shown[which], inner.rows); at += 1) {
      const y = inner.y + at;
      const on = here && at === cursor[which];
      if (which === "files") drawNode(frame, inner, y, roots[at]!, true, on ? palette().focusBg : null, on);
      else if (which === "history") drawCommitRow(frame, inner, y, COMMITS[at]!, on, deps.clock(), NF.commit);
      // The first of an Item's two rows alone: its list clips the second.
      else {
        const pr = which === "prs" ? ITEMS.openPRs[at]! : null;
        drawItem(frame, { ...inner, y, rows: 1 }, { item: pr ?? ITEMS.openIssues[at]!, pr }, y, on, deps.clock());
      }
    }
    drawPaneMarks(frame, rect, { title: `${title.number} ${title.words}`, below: totals[which] - shown[which] });
  }

  /** Moves the keys down or up the sidebar as one list, from box to box. */
  const move = (to: number): true => {
    let at = to;
    for (const each of BOXES) {
      if (at < shown[each]) {
        box = each;
        cursor[each] = Math.max(0, at);
        return true;
      }
      at -= shown[each];
    }
    box = "issues";
    cursor.issues = shown.issues - 1;
    return true;
  };
  const here = (): number => BOXES.slice(0, BOXES.indexOf(box)).reduce((sum, each) => sum + shown[each], 0) + cursor[box];
  const urlHere = (): string => {
    const at = cursor[box];
    if (box === "files") return `${URL}/${roots[at]!.folder ? "tree" : "blob"}/${HEAD.oid}/${roots[at]!.path}`;
    return box === "history" ? COMMITS[at]!.url : (box === "prs" ? ITEMS.openPRs : ITEMS.openIssues)[at]!.url;
  };
  const side: Pane = {
    hints: "",
    draw: () => {},
    top: () => void move(0),
    key(input, frame) {
      const last = BOXES.reduce((sum, each) => sum + shown[each], 0) - 1;
      const to = movedTo(here(), 5, input, last);
      if (to !== null) return move(to === "last" ? last : to);
      if (input.name === "enter" || (plainKey(input) && input.text === "l")) return full(box, cursor[box]);
      // As beside a list: the capitals scroll the body the keys are not in.
      if (plainKey(input) && /^[JKDU]$/.test(input.text)) return readme.key(press(input.text.toLowerCase()), frame);
      if (plainKey(input) && input.text === "w") return readme.key(input, frame);
      return linkKeys(input, frame, urlHere(), deps);
    },
  };

  return shell(deps, {
    crumb: [REPO],
    pane: () => (inside ? side : readme),
    go(place) {
      if (place !== "r") return full(BOX_PLACE[place], null);
      inside = false;
      return true;
    },
    draw(frame, body) {
      const boxes = (rect: Rect): void => {
        const rects = split(rect, "rows", [-18, -32, -27, -23]);
        BOXES.forEach((which, at) => drawBox(frame, rects[at]!, which));
      };
      if (body.columns >= PREVIEW_MIN_COLUMNS) {
        const { first, second } = splitPanes(body, [-62, -38]);
        readme.draw(frame, first, !inside, README);
        boxes(second);
      } else if (inside) {
        // No room for both: the half without the keys folds to its titles.
        drawClosedTab(frame, { ...body, rows: 1 }, { number: "gr", words: README });
        boxes(rest(body));
      } else {
        const rects = split(body, "rows", [-1, 1, 1, 1, 1]);
        readme.draw(frame, rects[0]!, true, README);
        BOXES.forEach((which, at) => drawClosedTab(frame, rects[at + 1]!, TITLE[which]));
      }
    },
    own(input) {
      const plain = plainKey(input);
      if (plain && input.text === "1") return full("prs", null);
      if (plain && input.text === "2") return full("issues", null);
      if (input.name !== "tab") return false;
      // README, then each box in turn.
      const stops = 1 + BOXES.length;
      const next = ((inside ? BOXES.indexOf(box) + 1 : 0) + (input.shift ? -1 : 1) + stops) % stops;
      inside = next > 0;
      if (inside) box = BOXES[next - 1]!;
      return true;
    },
    hints: () => (inside ? "tab next box · enter full list · 1/2 PRs/Issues · j k move · J K scroll README" : `tab sidebar · 1/2 PRs/Issues · gf files · gh history · ${readme.hints}`),
    help: [
      ["tab / shift+tab", "README, Files, History, PRs, Issues"],
      ["enter l", "open the box's full list, on this row"],
      ["1 2, gp gi", "the full PRs or Issues list"],
      ["gf gh", "the full tree, the full history"],
      ["gr", "the README"],
      ["J K, D U", "scroll the README from the sidebar"],
      ["w", "wrap code, or cut it at the edge"],
    ],
  });
}
