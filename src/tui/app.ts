// The TUI's process: a navigation stack of screens over the store, redrawn on the
// clock so ages and the poller's work show without a key. src/tui/screen.ts is what a screen is,
// src/tui/home.ts the first one; this module is the frame around them — the chrome, the keys every
// screen answers, the stack that `enter` pushes and `esc` pops — and the only place that talks to
// the terminal.

import { center, createCells, matchesShortcut, rowText, runApp, split, text, truncate, type Cells, type Frame, type Key, type Mouse, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { GhTransport } from "../github/index.ts";
import { defaultTransport, updatePullRequestBranch } from "../github/index.ts";
import type { Poller } from "../poller/index.ts";
import { COPIED_MS, HELP_FOOTER, HELP_KEYS, commonHints, coverPanes, drawCopied, drawFooter, drawHelp, drawPopup, drawRule, drawTopBar, footerHints, helpBox, keyHelp, resetPanes, type HelpView } from "./chrome.ts";
import { composeKey, drawComposer, remarkBox, type Composing } from "./composer.ts";
import { DEBUG_FOOTER, DEBUG_HELP, DEBUG_MARK, DEBUG_PLACEHOLDER, DEBUG_SAVED, DEBUG_TITLE, POINT_FOOTER, POINT_HELP, POINT_TITLE, TRAIL_LENGTH, actionOf, debugFileName, shortId, tuiSettings, type DebugSink, type TrailStep } from "./debug.ts";
import { boxOf, encodedPane, keySet, keysOf, type EncodedPane } from "./encode.ts";
import { homeScreen, type HomeDeps } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { followBackground, followScheme, palette, schemeNotices } from "./palette.ts";
import { EVERYWHERE, type HelpEntry, type HelpSection, type Intent, type ItemOpener, type RefreshPoller, type Screen, type ScreenDeps } from "./screen.ts";
import { searchScreen } from "./search-screen.ts";

/** How often the screen reads the store again: ages tick, and the poller's writes arrive. */
export const REDRAW_MS = 2000;

/** Starts a repeating tick and returns its cancel; injected so a test never waits. */
export type SetTimer = (tick: () => void, everyMs: number) => () => void;

const setIntervalTimer: SetTimer = (tick, everyMs) => {
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
};

export interface TuiDeps extends Omit<HomeDeps, "open" | "redraw" | "item" | "poller"> {
  /** The poller: the per-Item refreshes the Item page starts, from Home the ask for the
   * repositories the store has never fetched, and the schedule `runTui` starts once the first frame
   * is drawn. */
  poller: Pick<Poller, "start" | "status" | "refreshItem" | "refreshRepo" | "refreshMissing">;
  /** Opens an Item on GitHub; defaults to the owner's browser. */
  open?: (url: string) => void;
  /** Ends the app. Defaults to stopping the redraw, which is what a test wants. */
  quit?: () => void;
  /** Asks the terminal for the mouse, or gives it back; defaults to writing the terminal's own
   * sequences to stdout. */
  mouse?: MouseReporting;
  /** How often the screen reads the store again. */
  everyMs?: number;
  setTimer?: SetTimer;
  /** The sentence a second front end on this store earned, until the first key: that key takes it
   * away and still does its job. */
  warning?: string | null;
  /** Asks the terminal for its background colour again, after a scheme notice: a notice names no
   * colour, so the set it picks is retinted by the answer. Defaults to writing the question. */
  ask?: () => void;
  /** Writes the scheme mode's sequences to the terminal: the mode given back with the terminal on
   * the ctrl-z that stops the app, and the mode and the question again on the frame that takes it
   * back. Defaults to writing them to stdout when it is a TTY. */
  scheme?: (bytes: string) => void;
  /** The transport the Search's Track check and the Item page's branch write run through; defaults
   * to the process's own. */
  githubTransport?: GhTransport;
  /** Where a saved Debug comment goes. With it the TUI is in Debug mode; without it a normal run
   * shows and does nothing of Debug mode, and writes nothing. `main` builds it from
   * `FORGE_VIEW_DEBUG`. */
  debug?: DebugSink;
}

/** Asks the terminal for the mouse's reports, or gives them back: `true` while the screen on top
 * wants them, `false` when it stops, and once more when the app stops. */
export type MouseReporting = (on: boolean) => void;

/** The terminal's mouse reporting on and off: `1002` reports a button's press, its drag and its
 * let-go with no motion in between, and `1006` carries the cell as a number rather than a byte.
 * With them off the terminal keeps its own text selection. */
const MOUSE_ON = "\x1b[?1002h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1006l\x1b[?1002l";

/** Writes the terminal's own answer, as `ASK_BACKGROUND` is written: a terminal behind a pipe has
 * no mouse to ask for. */
const reportMouse: MouseReporting = (on) => {
  if (process.stdout.isTTY) process.stdout.write(on ? MOUSE_ON : MOUSE_OFF);
};

/** What the TUI is made of, apart from the terminal: what it draws, what a key does, how it stops. */
export interface TuiParts {
  view(frame: Frame): void;
  key(key: Key, frame: Frame): boolean;
  /** One chunk of what the terminal sends besides keys: DEC mode 2031's scheme notices arrive
   * here, since `tui` drops the private sequence that carries one. */
  notice(chunk: string): void;
  /** Stops the redraw. The terminal is the caller's. */
  stop(): void;
}

/** What the stack needs besides its screens: how the app ends, the time, and the warning. */
export interface StackDeps {
  /** Ends the app: `q` on Home, `ctrl-c` anywhere. */
  quit: () => void;
  /** Reads the time: `y`'s popup lives for `COPIED_MS` of it. */
  clock: Clock;
  /** Asks the terminal for the mouse, or gives it back; defaults to writing the terminal's own
   * sequences to stdout. */
  mouse?: MouseReporting;
  /** The sentence a second front end on this store earned, until the first key: that key takes it
   * away and still does its job. */
  warning?: string | null;
  /** The Search screen `/` opens over the screen on top, built by whoever wired the app. */
  search?: (under: Screen) => Screen;
  /** Asks for the frame after a screen's late intent lands; absent, the next tick draws it. */
  redraw?: () => void;
  /** What Debug mode needs, built where the store is: absent, the app is a normal run. */
  debug?: DebugMode;
}

/** Debug mode's two halves, as the stack needs them: where a saved Debug comment is written, and the
 * settings the store keeps, which the comment carries beside what the frame showed. */
export interface DebugMode {
  sink: DebugSink;
  settings: () => Record<string, string>;
}

/** The screens from Home up, and what the app draws and answers for all of them. */
export interface ScreenStack {
  /** Draws the chrome, the screen on top, `y`'s popup, and the help box when it is open. */
  view(frame: Frame): void;
  /** Applies one key anywhere: true when it did something. */
  key(key: Key, frame: Frame): boolean;
  /** The screens from Home up, innermost last: what the breadcrumb draws. */
  screens(): readonly Screen[];
  /** Stops what every screen on the stack holds. */
  stop(): void;
}

/**
 * What a frame says when a screen could not draw itself, in place of the body it did not finish:
 * the error's own words, so a store that fails under the frame is read, not swallowed.
 */
function drawFailure(frame: Frame, body: Rect, message: string): void {
  if (body.rows < 1 || body.columns < 1) return;
  const words = truncate(`could not draw this frame: ${message}`, Math.max(0, body.columns - 1));
  text(frame, body.x, body.y, words, frame.styles.style({ fg: palette().tone.bad }), body);
}

/** An error's own words, for a frame that has to say them. */
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `ctrl-]`, as the terminal sends it. The byte both `ctrl-]` and `ctrl-}` send reads as `}`, so a real
 * terminal's press is the shifted spelling and a test's `ctrl+]` is not: both are the one key. */
const isDebugKey = (input: Key): boolean => input.ctrl && !input.alt && (input.text === "]" || input.text === "}");

/** The key the remark's composer reads as a line: its own `enter`, which `shift-enter` stands for —
 * the box's `enter` is the one that writes the comment. */
const LINE_KEY: Key = { name: "enter", text: "", base: "enter", event: "press", ctrl: false, alt: false, shift: false, alone: true };

/** `shift-enter`, the chord that starts a line in the remark. A terminal with the kitty keyboard
 * protocol sends it as `newline` held with shift, which `matchesShortcut` does not name, and a key
 * pressed as `shift+enter` is the other spelling of the one chord. */
const startsLine = (input: Key): boolean => matchesShortcut(input, "shift+enter") || (input.name === "newline" && input.shift);

/** `value` kept between `least` and `most`, however far apart a small frame leaves them. */
const within = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, Math.max(least, most)));

/** The frame as `ctrl-]` froze it: the cells the owner is describing, kept so a tick can draw them
 * again exactly, whatever the poller wrote meanwhile. */
function freezeFrame(frame: Frame): Cells {
  const { cells } = frame;
  return {
    columns: cells.columns,
    rows: cells.rows,
    chars: cells.chars.slice(),
    styles: cells.styles.slice(),
    widths: cells.widths.slice(),
    clusters: [...cells.clusters],
    ambiguousWidth: cells.ambiguousWidth,
  };
}

/** Puts a frozen frame back where the terminal still has the cells for it: a resize keeps the part of
 * the frame the new size holds and leaves the rest clear, since the frame was a picture of the one
 * before it. */
function restoreFrame(frame: Frame, frozen: Cells): void {
  const { cells } = frame;
  const columns = Math.min(cells.columns, frozen.columns);
  for (let y = 0; y < Math.min(cells.rows, frozen.rows); y++) {
    const from = y * frozen.columns;
    const at = y * cells.columns;
    cells.chars.set(frozen.chars.subarray(from, from + columns), at);
    cells.styles.set(frozen.styles.subarray(from, from + columns), at);
    cells.widths.set(frozen.widths.subarray(from, from + columns), at);
  }
  cells.clusters = [...frozen.clusters];
}

/**
 * The cells `rect` covers of the frame it froze, exactly as they were drawn: one string per row, its
 * borders and spaces included. Read through the library's own row reader, so a wide glyph and a
 * cluster come back whole — the cluster list is the frozen frame's, and the index a copied cell
 * names is the one it has there. A cell the terminal has taken away since is the blank it now is.
 */
function cellsIn(cells: Cells, rect: Rect): string[] {
  const rows: string[] = [];
  for (let y = rect.y; y < rect.y + rect.rows; y++) {
    const row = createCells(rect.columns, 1);
    row.clusters = cells.clusters;
    for (let column = 0; column < rect.columns; column++) {
      const x = rect.x + column;
      const inside = y >= 0 && y < cells.rows && x >= 0 && x < cells.columns;
      const at = y * cells.columns + x;
      row.chars[column] = inside ? (cells.chars[at] ?? 0x20) : 0x20;
      row.styles[column] = inside ? (cells.styles[at] ?? 0) : 0;
      row.widths[column] = inside ? (cells.widths[at] ?? 1) : 1;
    }
    rows.push(rowText(row, 0));
  }
  return rows;
}

/** The rectangle drawn over the frozen frame: the cells it covers keep what they drew, so the file
 * keeps them verbatim, and its edge is inverted, so the owner sees which cells the comment names. */
function drawRectangle(frame: Frame, picked: Rect | null): void {
  if (picked === null) return;
  const { cells } = frame;
  const ink = frame.styles.style({ inverse: true });
  const right = picked.x + picked.columns - 1;
  const below = picked.y + picked.rows - 1;
  for (let y = Math.max(0, picked.y); y <= below && y < cells.rows; y++) {
    for (let x = Math.max(0, picked.x); x <= right && x < cells.columns; x++) {
      // The edge of the rectangle, and never the right half of the wide glyph its left half draws.
      if (x !== picked.x && x !== right && y !== picked.y && y !== below) continue;
      const at = y * cells.columns + x;
      if (cells.widths[at] === 0) continue;
      cells.styles[at] = ink;
    }
  }
}

/** Clears one row of a frozen frame, so the box over it says its own keys there whole. */
function clearRow(frame: Frame, row: Rect): void {
  text(frame, row.x, row.y, " ".repeat(Math.max(0, row.columns)), frame.styles.style({}), row);
}

/** Where a pointing key steps the rectangle: which way it moves a cell, or which of its sides it
 * makes a cell bigger (`1`) or smaller (`-1`). */
type Step = { dx: number; dy: number } | { dw: number; dh: number };

/**
 * What one key does to the rectangle while the owner points, or null for a key that is none of them.
 * `h`/`j`/`k`/`l` and the arrows move it a cell; the same four held with shift size it, the key
 * naming the edge they grow it at — `shift+l` adds a column at its right, `shift+j` a row below it —
 * or the one opposite, which they take a column or a row away from: the corner stays put.
 */
function pointingStep(input: Key): Step | null {
  if (input.ctrl || input.alt) return null;
  const key = input.name === "char" ? input.text : input.name;
  const left = key === "left" || key === "h";
  const right = key === "right" || key === "l";
  const up = key === "up" || key === "k";
  const down = key === "down" || key === "j";
  if (input.shift) {
    const dw = right ? 1 : left ? -1 : 0;
    const dh = down ? 1 : up ? -1 : 0;
    return dw === 0 && dh === 0 ? null : { dw, dh };
  }
  const dx = right ? 1 : left ? -1 : 0;
  const dy = down ? 1 : up ? -1 : 0;
  return dx === 0 && dy === 0 ? null : { dx, dy };
}

/** The rectangle after one step, kept inside `body`: a rectangle always names at least one cell the
 * frame has, whichever way the owner points it. */
function stepped(picked: Rect, step: Step, body: Rect): Rect {
  if ("dw" in step) {
    const widest = Math.max(1, body.x + body.columns - picked.x);
    const tallest = Math.max(1, body.y + body.rows - picked.y);
    return {
      ...picked,
      columns: Math.max(1, Math.min(picked.columns + step.dw, widest)),
      rows: Math.max(1, Math.min(picked.rows + step.dh, tallest)),
    };
  }
  return {
    ...picked,
    x: within(picked.x + step.dx, body.x, body.x + body.columns - picked.columns),
    y: within(picked.y + step.dy, body.y, body.y + body.rows - picked.rows),
  };
}

/**
 * The trail the top bar draws: every screen's crumbs in order, less a segment the one before it
 * already named. An Item page names itself `owner/name#314`, the repository it is in joined to its
 * number; when the Repository view of that same repository is under it, the bar says the repository
 * once and the Item adds `#314` — `Home › owner/name › #314`. Under any other screen — Home, or
 * another Item the Links opened it from — that repository was not named yet, so the Item's crumb
 * stands whole: `Home › owner/name#314`.
 */
function crumbTrail(screens: readonly Screen[]): string[] {
  const trail: string[] = [];
  for (const crumb of screens.flatMap((each) => each.breadcrumb())) {
    const above = trail.at(-1);
    // The segment below already named this one: `owner/name` over `owner/name` is said once.
    if (crumb === above) continue;
    if (above !== undefined && crumb.startsWith(`${above}#`)) trail.push(crumb.slice(above.length));
    else trail.push(crumb);
  }
  return trail;
}

/**
 * The frame around a stack of screens: Home at the bottom, whatever `enter` pushed on top. The
 * chrome it draws and the popup it raises belong to no screen, and so do the keys every screen
 * answers: `?`, `q`, `h`, `esc` and `ctrl-c`, the warning a second front end earned — which the
 * first key dismisses and then goes on to do its job — and the screen on top, which sees every key
 * before any of them.
 */
export function screenStack(home: Screen, deps: StackDeps): ScreenStack {
  const stack: Screen[] = [home];
  let stopped = false;
  let warning = deps.warning ?? null;
  let help = false;
  /** Where the `?` box is scrolled, for a terminal too short to hold it whole. */
  const helpView: HelpView = { top: 0, max: 0, page: 1 };
  /** The last frame's failure, until a frame draws itself again: what the body says meanwhile. */
  let failure: string | null = null;
  /** What `y` last copied, and until when the popup says so. */
  let copied: { url: string; until: number } | null = null;
  /** Until when the popup says the last Debug comment was saved, as `y`'s says what it copied. */
  let saved: number | null = null;
  /** The Debug comment being written, and the frame it was opened over: both null outside one. */
  let remark: Composing | null = null;
  let frozen: Cells | null = null;
  /** Whether the owner is pointing at what the comment is about: the mode `ctrl-]` opens before the
   * composer takes the remark, and which throws the whole comment away. */
  let pointing = false;
  /** The rectangle the owner set over the frozen frame, by drag or with the keys: null while they
   * have set none, and kept while they write, so the comment carries it. */
  let picked: Rect | null = null;
  /** Where the drag that is setting the rectangle started; null outside one. */
  let anchor: { x: number; y: number } | null = null;
  /** Whether the `?` box was open when the comment started: the picture it froze has the box, and
   * giving the comment up gives the box back. */
  let frozenHelp = false;
  /** The composer's box as it stands over the frozen frame, for the comment it writes. */
  let remarkPane: EncodedPane | null = null;
  /** The `?` box's pane as the last draw put it up, and null while it is closed or has no room. */
  let helpPane: EncodedPane | null = null;
  /** The top bar's corner and the footer's keys as the frame the comment describes drew them: the
   * composer covers both, so the file keeps the frame they belong to. */
  let corner: string | null = null;
  let footWords = "";
  let frozenCorner: string | null = null;
  let frozenFoot = "";
  /** The steps that led here, in Debug mode only, and the screen each one left on top. */
  const trail: TrailStep[] = [];
  const debug = deps.debug ?? null;
  /** Whether the terminal is reporting the mouse for the screen on top, and how to ask it. */
  let reporting = false;
  const report = deps.mouse ?? reportMouse;
  const top = (): Screen => stack[stack.length - 1]!;

  /** The frame a Debug comment describes: the cells it froze, whatever the terminal has resized to
   * since, or the frame drawn now when no comment is open. */
  const commentRect = (frame: Frame): Rect =>
    frozen === null ? frame.rect : { x: frame.rect.x, y: frame.rect.y, columns: frozen.columns, rows: frozen.rows };
  /** The body between the top bar and the rule: where the `?` box and the composer float. */
  const bodyOf = (rect: Rect): Rect => split(rect, "rows", [1, -1, 1, 1])[1]!;
  /** Ends the Debug comment, pointed at or written: the frame it froze is the frame drawn again,
   * whatever happened while it stood still, and the mouse goes back to what the screen on top asks. */
  function endDebug(): void {
    remark = null;
    frozen = null;
    remarkPane = null;
    pointing = false;
    picked = null;
    anchor = null;
    help = frozenHelp;
    frozenHelp = false;
    follow();
  }

  /** `ctrl-]` in Debug mode: starts pointing at the frozen frame, or throws the Debug comment being
   * pointed at or written away. A box with no room draws nothing and holds no keys, so the key is no
   * one's there — as the `?` box and the Note composer are when their box has no room. */
  function debugKey(frame: Frame): boolean {
    if (pointing || remark !== null) {
      endDebug();
      return true;
    }
    if (remarkBox(bodyOf(commentRect(frame))) === null) return false;
    frozen = freezeFrame(frame);
    // The comment describes the frame it was opened over, whose corner and footer the boxes over it
    // take over: they are kept with the remark's own box when it is written.
    frozenCorner = corner;
    // The `?` box's own footer says its keys in prose, so the set it draws is the one written here.
    frozenFoot = help ? HELP_KEYS : keysOf(footWords);
    // The box is part of the picture the comment froze: pointing closes it so it holds no key, and
    // the comment's `?` lists the pointing's own keys instead.
    frozenHelp = help;
    help = false;
    pointing = true;
    picked = null;
    anchor = null;
    follow();
    return true;
  }

  /**
   * A key while the owner points at the frame: the mouse or the keys set the rectangle, `enter` moves
   * on to the remark with or without one, `esc` or `ctrl-]` throw the comment away, and `?` opens the
   * box that names these keys. Pointing holds every key, so nothing typed reaches the frame it froze.
   */
  function pointKey(input: Key, frame: Frame): boolean {
    // A box the owner opened over the frozen frame holds the keys, as the `?` box does everywhere.
    if (help) {
      if (input.name === "escape" || (!input.ctrl && !input.alt && input.text === "?")) help = false;
      else keyHelp(helpView, input);
      return true;
    }
    if (input.mouse !== undefined) {
      pointAt(input.mouse, frame);
      return true;
    }
    if (input.name === "escape") {
      endDebug();
      return true;
    }
    if (input.name === "enter") return writeRemark(frame);
    if (input.ctrl && !input.alt && input.text === "c") {
      deps.quit();
      return true;
    }
    if (!input.ctrl && !input.alt && input.text === "?") {
      help = true;
      helpView.top = 0;
      return true;
    }
    const body = bodyOf(commentRect(frame));
    const step = pointingStep(input);
    if (step !== null) picked = stepped(picked ?? center(body, 1, 1), step, body);
    return true;
  }

  /** Leaves pointing for the composer: the remark is written over the same frozen frame, with the
   * rectangle the owner set or none. A terminal that shrank past the box's room gives the comment up
   * instead, as the draw does when the box it held has no room. */
  function writeRemark(frame: Frame): boolean {
    if (remarkBox(bodyOf(commentRect(frame))) === null) {
      endDebug();
      return true;
    }
    remark = { title: { lead: DEBUG_TITLE }, body: "", caret: 0, error: null };
    pointing = false;
    anchor = null;
    // The mouse reports were pointing's: the composer writes with the keys alone.
    follow();
    return true;
  }

  /** The mouse setting the rectangle: a press starts it at the cell, a drag takes it from there to
   * the cell under the mouse, and the let-go leaves it where the drag left it. A cell off the body is
   * kept inside it, so a drag that leaves the terminal still names cells the frame has. */
  function pointAt(mouse: Mouse, frame: Frame): void {
    // Only the left button points: a right-click, a wheel or a middle click sets nothing.
    if (mouse.button !== "left") return;
    const body = bodyOf(commentRect(frame));
    const x = within(mouse.x, body.x, body.x + body.columns - 1);
    const y = within(mouse.y, body.y, body.y + body.rows - 1);
    if (mouse.action === "press") anchor = { x, y };
    if (anchor === null) return;
    if (mouse.action !== "press" && mouse.action !== "drag") return;
    picked = {
      x: Math.min(anchor.x, x),
      y: Math.min(anchor.y, y),
      columns: Math.abs(x - anchor.x) + 1,
      rows: Math.abs(y - anchor.y) + 1,
    };
  }

  /** A key while the Debug comment's composer holds the screen: `enter` writes it, `shift-enter` makes
   * a line, `esc` throws it away, and every other key is the body's — `ctrl-c` quits, as it does over
   * any box. `enter` is the key that writes it, so the chord that makes a line here is the shifted
   * one. */
  function remarkKey(input: Key, frame: Frame): boolean {
    if (input.name === "escape") {
      endDebug();
      return true;
    }
    if (startsLine(input)) {
      if (remark !== null) composeKey(remark, LINE_KEY);
      return true;
    }
    if (input.name === "enter") {
      saveRemark(frame);
      return true;
    }
    if (input.ctrl && !input.alt && input.text === "c") {
      deps.quit();
      return true;
    }
    if (remark !== null) composeKey(remark, input);
    return true;
  }

  /** Writes the Debug comment the composer holds, and says so in the popup `y`'s answers use. */
  function saveRemark(frame: Frame): void {
    const writing = remark;
    if (writing === null || debug === null) return;
    const picture = frozen;
    const at = new Date(deps.clock()).toISOString();
    const id = shortId();
    const settings = debug.settings();
    // The comment's term and chrome are the frame it describes, not a terminal resized since: the
    // panes the screens encoded are that frozen frame's shape, so its boxes are too.
    const described: Rect =
      picture === null
        ? frame.rect
        : { x: frame.rect.x, y: frame.rect.y, columns: picture.columns, rows: picture.rows };
    const [bar, , , foot] = split(described, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
    // What each screen says of itself, and what the screen on top drew: a screen under it is not on
    // screen, so only the one on top has panes to write.
    const encoded = stack.map((each) => each.encode());
    const right = [DEBUG_MARK, frozenCorner].filter((each) => each !== null && each !== "").join(" · ");
    const comment = {
      v: 1,
      id,
      at,
      c: writing.body,
      // The rectangle the owner pointed at, cut from the cells it froze rather than drawn again: a
      // cell that has changed since — the poller wrote, the terminal moved the pane — is not the one
      // the owner meant.
      ...(picked === null || picture === null ? {} : { r: { b: boxOf(picked), t: cellsIn(picture, picked) } }),
      term: [described.columns, described.rows],
      sch: palette().scheme,
      // `set` and `trail` are written only when they have something to say, as every key of the file
      // is: an empty map and an empty list are what a run that changed nothing already says.
      ...(Object.keys(settings).length === 0 ? {} : { set: settings }),
      trail,
      // The stack from Home up, each screen with the kind it gives itself and the fields that differ
      // from their defaults, then every pane on screen: the chrome the app draws, the one on top's
      // own panes, and the boxes that float over them.
      stack: encoded.map((each) => each.stack),
      panes: [
        encodedPane("top", bar, { rows: [[crumbTrail(stack).join(" › "), ...(right === "" ? [] : [right])]] }),
        ...(encoded.at(-1)?.panes ?? []),
        ...(helpPane === null ? [] : [helpPane]),
        ...(remarkPane === null ? [] : [remarkPane]),
        encodedPane("foot", foot, { keys: frozenFoot }),
      ],
    };
    try {
      debug.sink(debugFileName(at, id), JSON.stringify(comment));
    } catch (error) {
      // The write failed — the folder the store lives in is not writable, or the disk is full. The box
      // stays open with the reason on its border, and the remark the owner wrote is still theirs.
      writing.error = wordsOf(error);
      return;
    }
    endDebug();
    saved = deps.clock() + COPIED_MS;
  }

  /** Adds one key or click to the trail, with the kind of screen it left on top. The composer's own
   * keys are the remark, not the steps that led to it, so nothing typed into it is recorded. */
  function record(input: Key): void {
    const action = actionOf(input);
    if (action === null) return;
    trail.push([action, top().encode().stack.s]);
    if (trail.length > TRAIL_LENGTH) trail.splice(0, trail.length - TRAIL_LENGTH);
  }

  /** The `?` box's sections: `ctrl-]` stands under `Everywhere` in Debug mode, before the box is
   * measured and drawn, so the help says the key in the one mode that answers it. */
  function helpSections(sections: readonly HelpSection[]): readonly HelpSection[] {
    if (debug === null) return sections;
    const entry: HelpEntry = ["ctrl-]", DEBUG_HELP];
    if (!sections.some((section) => section.name === EVERYWHERE)) return [{ name: EVERYWHERE, entries: [entry] }, ...sections];
    return sections.map((section) => (section.name === EVERYWHERE ? { name: section.name, entries: [...section.entries, entry] } : section));
  }

  /** Asks the terminal for the mouse, or gives it back. While the owner points, the comment needs the
   * reports even on a screen that never asks for them — the drag is what the rectangle starts as —
   * and the rest of the time the screen on top says: a screen that draws its body another way, or
   * leaves the stack, gives the owner the terminal's own selection back. */
  function follow(): void {
    const wanted = pointing || (top().wantsMouse?.() ?? false);
    if (wanted === reporting) return;
    reporting = wanted;
    report(wanted);
  }

  /** Pops one screen; false on Home, which has nowhere to go back to. */
  function back(): boolean {
    if (stack.length < 2) return false;
    stack.pop()?.stop?.();
    return true;
  }

  /** Does what a screen said a key means: another screen on top, or the popup `y` raises. */
  function apply(intent: Intent): void {
    if (intent.kind === "pop") {
      back();
      return;
    }
    if (intent.kind === "copied") {
      copied = { url: intent.url, until: deps.clock() + COPIED_MS };
      return;
    }
    if (intent.kind === "replace") stack.pop()?.stop?.();
    stack.push(intent.screen);
  }

  /** One key, as the app answers it: the Debug comment first — pointing, then the `?` box and the
   * composer it opens — then the `?` box, then the screen on top, then the keys every screen leaves
   * to the app. The trail records what it did afterwards, since the last of a step is the screen it
   * left on top. */
  function answer(input: Key, frame: Frame): boolean {
    // The warning a second front end earned is the footer until the owner touches the keys: the
    // first key takes it away and then does its job, exactly as it would with no warning up. The
    // frame is owed for the warning alone, so a key nothing else answers still says it did this.
    const dismissing = warning !== null;
    warning = null;
    // `ctrl-]` is the app's in Debug mode, before the screen on top or any box of its own sees it:
    // it works over everything, a field being typed in included, and the comment's own composer takes
    // it as the way out.
    if (debug !== null && isDebugKey(input)) return debugKey(frame);
    if (pointing) return pointKey(input, frame);
    if (remark !== null) return remarkKey(input, frame);
    if (help) {
      if (input.name === "escape" || input.text === "?") help = false;
      else keyHelp(helpView, input);
      return true;
    }
    // The screen on top sees every key first: one typing in a field, or holding a confirm open,
    // must not have `q`, `h`, `?`, `esc` or `ctrl-c` answered for it. The app answers those only
    // when the screen says the key did nothing.
    const answering = top();
    // A key that throws — a screen reading the store that just failed under it — answered
    // nothing: the frame says what happened, and the app still answers the keys below.
    let step: boolean | Intent | Promise<boolean | Intent> = false;
    try {
      step = answering.key(input, frame);
    } catch (error) {
      failure = wordsOf(error);
      deps.redraw?.();
    }
    // A screen may answer once the work the key started lands: it says which screen to open after
    // the Track it asked GitHub for, not before.
    if (step instanceof Promise) {
      void step.then(
        (settled) => {
          // The app has stopped, or the screen that asked left the stack: what it answers belongs
          // to nobody, and no frame is owed for it.
          if (stopped || top() !== answering) return;
          if (typeof settled !== "boolean") apply(settled);
          deps.redraw?.();
        },
        // A screen whose key threw said nothing the app can draw: the failure is the screen's to
        // show, and catching it here keeps a late answer from taking the process down.
        () => {},
      );
      return true;
    }
    if (typeof step !== "boolean") {
      apply(step);
      return true;
    }
    if (step) return true;
    if (input.ctrl && input.text === "c") {
      deps.quit();
      return true;
    }
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const plain = !input.ctrl && !input.alt && input.alone;
    // `/` opens Search over the screen on top, as `?` opens the keys over it: every screen has it.
    if (plain && input.text === "/" && deps.search) {
      apply({ kind: "push", screen: deps.search(top()) });
      return true;
    }
    if (plain && input.text === "q") {
      if (!back()) deps.quit();
      return true;
    }
    if (input.name === "escape" || (plain && input.text === "h")) return back() || dismissing;
    if (plain && input.text === "?") {
      // Every box opens at its top, wherever the last one was left.
      help = true;
      helpView.top = 0;
      return true;
    }
    return dismissing;
  }

  return {
    view: (frame) => {
      const screen = top();
      const [bar, body, rule, foot] = split(frame.rect, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
      // While a Debug comment is pointed at or written the frame stands still: a tick draws the cells
      // it was frozen on, so the poll cannot move what the owner is describing. Over them the app
      // draws only what the comment itself says — the rectangle it points at, the footer's keys, and
      // the box that holds the keys, which is the `?` box while pointing and the composer while
      // writing.
      if (frozen !== null) {
        restoreFrame(frame, frozen);
        resetPanes(frame);
        drawRectangle(frame, picked);
        // The boxes over the frozen frame stay inside what is still visible of it, so a larger
        // terminal never stretches them past its columns and rows, and a smaller one still ends the
        // comment when the box has no room.
        const visible: Rect = {
          x: frame.rect.x,
          y: frame.rect.y,
          columns: Math.min(frame.rect.columns, frozen.columns),
          rows: Math.min(frame.rect.rows, frozen.rows),
        };
        const [, frozenBody, , frozenFoot] = split(visible, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
        const box = remark === null ? null : remarkBox(frozenBody);
        if (remark !== null && box === null) {
          // The terminal shrank past the room a box needs: it draws nothing, so it holds no keys and
          // the comment goes with it, as the Note composer's does.
          endDebug();
        } else {
          // The box's footer is its own keys, and the frozen row under them is not: the row starts
          // clear. The box takes the keys, and no pane is drawn in this pass, so the frame it stands
          // over is the picture the owner is pointing at or writing about.
          clearRow(frame, frozenFoot);
          if (remark !== null && box !== null) {
            coverPanes(frame);
            drawComposer(frame, box, remark, DEBUG_PLACEHOLDER);
            drawFooter(frame, frozenFoot, DEBUG_FOOTER, null);
            remarkPane = encodedPane("remark", box, { bd: "s", t: DEBUG_TITLE });
          } else {
            drawFooter(frame, frozenFoot, help ? HELP_FOOTER : POINT_FOOTER, null);
            if (help) {
              coverPanes(frame);
              drawHelp(frame, frozenBody, POINT_TITLE, POINT_HELP, helpView);
            }
          }
          return;
        }
      }
      // A box that takes the keys covers this frame's panes, and none does until one says it draws:
      // the `?` box here when the body has room for it, and each screen's own before its panes draw.
      // The pass starts with no box over them, so a box no room lets draw never leaves the panes
      // behind it without the border that marks where the keys are.
      resetPanes(frame);
      // The title and sections are read once for the whole pass — here, before the screen draws, for
      // the cover, and later, for the box itself — so the two agree: a screen's `help()` can follow
      // what its own draw found (the Item page's panes are the columns its draw gave them), and a
      // second read would draw a box the panes were not made to give way to.
      const title = help ? screen.helpTitle() : "";
      const sections = help ? helpSections(screen.help()) : [];
      // The box the keys are in is the whole of what the file says of the `?` help: its box and its
      // key set, never the words it draws.
      const boxed = help ? helpBox(body, title, sections) : null;
      helpPane =
        boxed === null
          ? null
          : encodedPane("help", boxed.box, {
              bd: "s",
              t: title,
              keys: keySet(sections.flatMap((section) => section.entries.map(([shortcut]) => shortcut))),
            });
      if (boxed !== null) coverPanes(frame);
      // The body says how old the data it drew is; the corner is about what is on screen. A screen
      // that throws while drawing — the store's file gone from under its connection is how that
      // happens — leaves its error on the frame instead of ending the loop that draws it: the
      // terminal, the keys and the next frame are the owner's, and a TUI that dies tells them nothing.
      corner = null;
      try {
        corner = screen.draw(frame, body);
        failure = null;
      } catch (error) {
        failure = wordsOf(error);
      }
      if (failure !== null) drawFailure(frame, body, failure);
      // The tick that redraws for the corner's age retires `y`'s popup too: it raises no timer, and
      // neither does the one a saved Debug comment leaves.
      const now = deps.clock();
      if (copied && now >= copied.until) copied = null;
      if (copied) drawCopied(frame, body, copied.url);
      if (saved !== null && now >= saved) saved = null;
      if (saved !== null) drawPopup(frame, body, DEBUG_TITLE, DEBUG_SAVED);
      drawTopBar(frame, bar, crumbTrail(stack), corner, debug === null ? null : DEBUG_MARK);
      drawRule(frame, rule);
      // A screen that says its whole footer is drawn as it wrote it: the app adds nothing to it.
      // While the `?` box is open the footer is the box's own keys: the screen behind it is not
      // what the keys reach.
      const own = screen.footer?.() ?? null;
      const hints = help
        ? HELP_FOOTER
        : (own ?? footerHints(screen.hints(), commonHints(stack.length > 1 ? "q back" : "q quit", debug !== null), foot.columns));
      // The footer's key set goes into a Debug comment as the frame the comment describes had it.
      footWords = hints;
      drawFooter(frame, foot, hints, warning);
      if (help) drawHelp(frame, body, title, sections, helpView);
      // The screen on top just drew itself: the mouse is the terminal's until it asks for it.
      follow();
    },
    key: (input, frame) => {
      // The step is recorded after it lands, in Debug mode only: the kind of screen in the trail is
      // the one the key left on top. What the owner points or types into the comment is the comment,
      // and no step that led to it.
      const comment = pointing || remark !== null;
      const done = answer(input, frame);
      if (debug !== null && !comment && !isDebugKey(input)) record(input);
      return done;
    },
    screens: () => stack,
    stop: () => {
      stopped = true;
      for (const screen of stack) screen.stop?.();
      // The app is giving the terminal back: the mouse goes with it.
      if (reporting) {
        reporting = false;
        report(false);
      }
    },
  };
}

/** Opens an Item in the owner's browser. A failure earns no line: GitHub is a click away. */
export function openInBrowser(url: string): void {
  Bun.spawn([process.platform === "darwin" ? "open" : "xdg-open", url], { stdio: ["ignore", "ignore", "ignore"] });
}

/**
 * The TUI's parts. A test builds these against a store and hands `view` and `key` to
 * `createTestApp`, which never opens a terminal; `runTui` hands them to `runApp`.
 */
export function tuiParts(deps: TuiDeps): TuiParts {
  const { store, poller, clock } = deps;
  let redraw = (): void => {};
  let stopped = false;
  const timer = (deps.setTimer ?? setIntervalTimer)(() => redraw(), deps.everyMs ?? REDRAW_MS);
  const halt = (): void => {
    if (stopped) return;
    stopped = true;
    timer();
    stack.stop();
  };
  /** Asks for another frame, unless the app has stopped: work a key started lands after the key. */
  const redrawNow = (): void => {
    if (!stopped) redraw();
  };
  const common: ScreenDeps & { poller: RefreshPoller } = { store, poller, clock, open: deps.open ?? openInBrowser, redraw: redrawNow };
  // The Item page every list pushes, built once: it reads the poller's per-Item refresh and writes
  // the branch through src/github's Update branch.
  const transport = deps.githubTransport ?? defaultTransport;
  const itemDeps = { ...common, poller, updateBranch: (repo: string, number: number) => updatePullRequestBranch(transport, repo, number) };
  const item: ItemOpener = (repo, number) => itemScreen(itemDeps, repo, number);
  const stack = screenStack(homeScreen({ ...common, item }), {
    quit: deps.quit ?? halt,
    warning: deps.warning ?? null,
    clock,
    mouse: deps.mouse,
    // `/` opens Search over the screen on top, as `?` opens the keys over it.
    search: (under) => searchScreen({ ...common, item, githubTransport: deps.githubTransport }, under),
    redraw: redrawNow,
    // A saved Debug comment carries the settings the store keeps, since a frame cannot show them.
    debug: deps.debug === undefined ? undefined : { sink: deps.debug, settings: () => tuiSettings(store) },
  });
  /** The start of a notice the previous chunk left unfinished. */
  let carried = "";
  /** Whether the app is stopped with the terminal's scheme mode given back, until a frame resumes. */
  let suspended = false;
  const scheme = deps.scheme ?? writeScheme;
  return {
    view: (frame) => {
      redraw = frame.redraw;
      // A frame after a ctrl-z is the resume: the terminal is asked its scheme again, for a theme
      // changed while the app was stopped, and the notice that answers draws in it.
      if (suspended) {
        suspended = false;
        scheme(ASK_SCHEME_ON + ASK_SCHEME);
      }
      stack.view(frame);
    },
    key: (key, frame) => {
      // The terminal's answer to the background question is not a key press: it picks the palette
      // and draws the frame again, before any screen, warning or popup sees it.
      if (key.name === "reply") {
        followBackground(key.text);
        frame.redraw();
        return true;
      }
      // `tui` stops the process on ctrl-z only when the key goes unanswered, so the app answers it
      // here, before any screen, popup or overlay hears it: ctrl-z suspends from every screen, the
      // `?` box and the warning included, and leaving them up is the owner's business on the way
      // back. The scheme mode goes back with the terminal, so a theme change while the app is
      // stopped is no notice typed into the shell that holds it; the frame after the resume asks the
      // mode and the scheme again.
      if (matchesShortcut(key, "ctrl+z")) {
        suspended = true;
        scheme(ASK_SCHEME_OFF);
        return false;
      }
      return stack.key(key, frame);
    },
    notice: (chunk) => {
      // The terminal changed its own scheme: drawn in that scheme's set at once, untinted because a
      // notice names no colour, then the background is asked again for the page to retint it on. A
      // chunk that carries two notices is read as the newer one, the last it names.
      const read = schemeNotices(chunk, carried);
      carried = read.carry;
      const scheme = read.schemes.at(-1);
      if (!scheme) return;
      followScheme(scheme);
      (deps.ask ?? askBackground)();
      redrawNow();
    },
    stop: halt,
  };
}

/** The one question the TUI asks the terminal: its background colour, as OSC 11. The answer comes
 * back as a `reply` key, which the parts read for the palette (src/tui/palette.ts). */
const ASK_BACKGROUND = "\x1b]11;?\x1b\\";

/** Asks the terminal to say when its scheme changes, as DEC mode 2031, and asks it once itself: a
 * terminal that only ever answers this reports `dark` or `light` without a background colour. */
const ASK_SCHEME_ON = "\x1b[?2031h";
const ASK_SCHEME = "\x1b[?996n";
/** Gives the mode back when the TUI stops, so the terminal sends no notices into the shell it hands
 * back. */
const ASK_SCHEME_OFF = "\x1b[?2031l";

/** Writes the background question to the terminal, as `reportMouse` writes its modes: a terminal
 * behind a pipe has no answer to ask for. */
const askBackground = (): void => {
  if (process.stdout.isTTY) process.stdout.write(ASK_BACKGROUND);
};

/** Writes the scheme mode's sequences, as `reportMouse` writes the mouse's: a terminal behind a pipe
 * has no scheme to follow. */
const writeScheme = (bytes: string): void => {
  if (process.stdout.isTTY) process.stdout.write(bytes);
};

/** Runs the screens in the terminal until the owner quits, and reports the exit code. */
export async function runTui(deps: TuiDeps): Promise<number> {
  let quit = (): void => {};
  const parts = tuiParts({ ...deps, quit: () => quit() });
  const app = runApp({ view: parts.view, keys: parts.key });
  quit = () => app.stop();
  // `runApp` draws and paints the first frame before it returns, so the poller's first cycle starts
  // after the frame the owner is waiting for: no `gh` spawn lands inside it.
  deps.poller.start();
  // Asked once the terminal is taken over, so its answer is read as a key instead of sitting until
  // a newline. `runApp` keeps `tui`'s terminal to itself, so the queries are written here; a
  // terminal behind a pipe has no answer to ask for, and keeps the light palette. The scheme mode
  // comes first, so a terminal that only reports its scheme answers before it moves.
  const terminal = process.stdout.isTTY === true;
  if (terminal) process.stdout.write(ASK_SCHEME_ON + ASK_SCHEME + ASK_BACKGROUND);
  // Those notices are private CSI sequences, which `tui`'s key reader drops: the app reads them off
  // the same chunks stdin hands `tui`.
  const onNotice = (chunk: Uint8Array | string): void => parts.notice(String(chunk));
  if (terminal) process.stdin.on("data", onNotice);
  const code = await app.done();
  if (terminal) {
    process.stdin.off("data", onNotice);
    process.stdout.write(ASK_SCHEME_OFF);
  }
  parts.stop();
  return code;
}
