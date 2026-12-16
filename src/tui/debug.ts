// Debug mode: its own vocabulary — the words the app says in it, the trail a Debug comment carries of
// the steps that led to it, the kind of screen each of those steps left on top, the settings the
// store keeps between runs, and the file a saved comment is written to — and the session that runs
// the comment: freezing the frame, pointing the rectangle, the composer, the file's write and the
// saved popup. `src/tui/app.ts` delegates its Debug keys, draws and trail to this module; `src/main.ts`
// builds the sink.

import { center, createCells, matchesShortcut, rowText, split, text, type Cells, type Frame, type Key, type Mouse, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { Store } from "../store/index.ts";
import { COPIED_MS, DEBUG_KEY, HELP_FOOTER, HELP_KEYS, coverPanes, drawFooter, drawHelp, drawPopup, keyHelp, resetPanes, type HelpView } from "./chrome.ts";
import { composeKey, drawComposer, remarkBox, type Composing } from "./composer.ts";
import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, DIFF_VIEW_SETTING, DIFF_WRAP_SETTING } from "./diff-view.ts";
import { boxOf, encodedPane, keysOf, type EncodedPane, type ScreenEncoding } from "./encode.ts";
import { ITEM_HISTORY_SETTING, SPLIT_DEFAULT, SPLIT_SETTING } from "./item-view.ts";
import { LOCAL_HISTORY_SETTING, LOCAL_HISTORY_WIDTH_SETTING } from "./local-view.ts";
import { palette } from "./palette.ts";
import { EVERYWHERE, type HelpEntry, type HelpSection } from "./screen.ts";
import { WRAP_SETTING } from "./wrap.ts";

/** Writes one Debug comment: the file it is kept in, and the JSON it holds. With one of these the TUI
 * is in Debug mode, and without it a normal run shows and does nothing of Debug mode. */
export type DebugSink = (fileName: string, text: string) => void;

/** The mark the top bar keeps at its right in Debug mode, so the owner always knows they can write a
 * Debug comment. */
export const DEBUG_MARK = "debug";

/** What the composer's border calls the box, and the help entry's words for the key that opens it. */
export const DEBUG_TITLE = "Debug comment";
export const DEBUG_HELP = "write a Debug comment about this screen";

/** What the composer says while it holds the keys, and what it leaves on screen once the comment is
 * written: the hints the Note composer has, in the words this box means. `shift-enter` is the chord
 * that makes a line, since the box's `enter` is the one that writes the comment. */
export const DEBUG_FOOTER = "enter save · shift-enter new line · esc cancel";
export const DEBUG_SAVED = "saved";

/** What an empty composer says where the remark would start: what a Debug comment is most useful
 * with, for the layout problems a remark alone describes badly. */
export const DEBUG_PLACEHOLDER = "draw a rectangle for layout problems";

/** What the footer offers while the owner points at what the comment is about: the keys that place
 * and size the rectangle, the key that moves on to the remark, and the two ways out. */
export const POINT_FOOTER = "h j k l ← ↓ ↑ → point · shift-arrows size · enter comment · ? keys · esc cancel";

/** What the `?` box calls pointing on the frame the comment froze, and the keys it lists under it: a
 * box that takes the keys says whose they are, as it does over every screen. */
export const POINT_TITLE = "Keys while pointing";
export const POINT_HELP: readonly HelpSection[] = [
  {
    name: "Debug pointing",
    entries: [
      ["h j k l, ← ↓ ↑ →", "move the rectangle one cell"],
      ["shift+← / shift+→", "one column narrower or wider"],
      ["shift+↑ / shift+↓", "one row shorter or taller"],
      ["mouse drag", "set the rectangle over the cells it covers"],
      ["enter", "write the comment, with or without a rectangle"],
      ["?", "close these keys"],
      [`esc, ${DEBUG_KEY}`, "cancel the comment and give back the screen it froze"],
    ],
  },
];

/** How many steps the trail keeps: the last 50 the owner took before the comment. */
export const TRAIL_LENGTH = 50;

/** One step of the trail: what the owner pressed, and the kind of screen it left on top. */
export type TrailStep = readonly [action: string, screen: string];

/** The keys a frame never records: the terminal's own answer to a question, and the modifier keys,
 * the focus and a key's release, none of which the owner took as a step. */
const NOT_A_STEP: ReadonlySet<string> = new Set(["reply", "focus", "blur", "shift", "ctrl", "alt", "release"]);

/** What a key or a click is written as in the trail: `j`, `ctrl-d`, `enter`, `click 12,7`. A click is
 * the left button going down on a cell; a wheel, a drag and a let-go are no step of their own yet, and
 * null is a key that is none — the terminal's answer, or a modifier alone. */
export function actionOf(input: Key): string | null {
  const mouse = input.mouse;
  if (mouse !== undefined) {
    return mouse.action === "press" && mouse.button === "left" ? `click ${mouse.x},${mouse.y}` : null;
  }
  if (NOT_A_STEP.has(input.name) || input.event === "release") return null;
  return `${input.ctrl ? "ctrl-" : ""}${input.alt ? "alt-" : ""}${input.base}`;
}

/** The settings the TUI keeps between runs, and the value each one has before the owner ever changed
 * it — keep each in step with the fallback its own module reads it with, since a value that only
 * looks changed would fill a comment with what a fresh run already does. */
const SETTINGS: readonly (readonly [key: string, fallback: string])[] = [
  [DIFF_VIEW_SETTING, "split"],
  [DIFF_TREE_SETTING, "shown"],
  [DIFF_WRAP_SETTING, "on"],
  [DIFF_TREE_WIDTH_SETTING, ""],
  [SPLIT_SETTING, String(SPLIT_DEFAULT)],
  [ITEM_HISTORY_SETTING, "shown"],
  [LOCAL_HISTORY_SETTING, "shown"],
  [LOCAL_HISTORY_WIDTH_SETTING, ""],
  [WRAP_SETTING, "on"],
];

/** The stored TUI settings the owner has changed, as the Debug comment writes them: the ones that
 * differ from what a run starts with, so a comment says what the frame cannot show. */
export function tuiSettings(store: Pick<Store, "setting">): Record<string, string> {
  const changed: Record<string, string> = {};
  for (const [key, fallback] of SETTINGS) {
    const value = store.setting(key);
    if (value !== null && value !== fallback) changed[key] = value;
  }
  return changed;
}

/** A Debug comment's id: four hex digits, short enough to keep a file name readable and wide enough
 * that two comments in the same second can still be told apart. */
export const shortId = (): string => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");

/** The file a Debug comment is kept in: its time first, without the colons a file name cannot carry,
 * so listing the folder gives the comments in the order the owner wrote them, then its own id. */
export const debugFileName = (at: string, id: string): string => `${at.slice(0, 19).replaceAll(":", "-")}Z-${id}.json`;

/** An error's own words, for a frame or a Debug box that has to say them. */
export const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the Debug session reads from the stack it runs over: the screens, chrome and help state the
 * app alone knows. */
export interface DebugHost {
  /** Reads the time: the comment's timestamp and the saved popup's deadline. */
  clock: Clock;
  /** Ends the app: `ctrl-c` while a Debug box holds the keys. */
  quit: () => void;
  /** The stack from Home up, as the comment writes each screen and the top bar's breadcrumb. */
  describe: () => { stack: readonly ScreenEncoding[]; crumb: string };
  /** The kind of screen on top, as the trail writes the step it took. */
  topKind: () => string;
  /** The top bar's corner and footer words as the last frame drew them. */
  corner: () => string | null;
  footWords: () => string;
  /** The `?` box's pane as the last draw put it up, and null when no box was drawn. */
  helpPane: () => EncodedPane | null;
  /** Takes the app's open `?` box off the screen while pointing, and gives it back when the comment ends. */
  takeHelp: () => boolean;
  restoreHelp: (open: boolean) => void;
  /** Re-asks the terminal for the mouse once pointing starts or ends. */
  follow: () => void;
}

/** What the Debug session writes with and reads the settings from. */
export interface DebugRun {
  sink: DebugSink;
  settings: () => Record<string, string>;
}

/** A Debug session: the comment flow the stack delegates to. */
export interface DebugSession {
  /** Whether this key belongs to the Debug flow: `ctrl-o` anywhere, or any key while a comment is open. */
  ownsKey(input: Key): boolean;
  /** Applies a key the Debug flow owns: true when it did something. */
  key(input: Key, frame: Frame): boolean;
  /** Adds one key or click to the trail, with the kind of the screen it left on top. */
  record(input: Key, screenKind: string): void;
  /** Whether pointing needs the terminal's mouse reports. */
  wantsMouse(): boolean;
  /** Draws the frozen frame and the boxes over it while a comment is open; false once none is. */
  draw(frame: Frame): boolean;
  /** Draws the saved popup until its deadline, on the frame the app drew. */
  drawSaved(frame: Frame, body: Rect, now: number): void;
  /** Adds `ctrl-o` to the sections of `?` under `Everywhere`. */
  helpSections(sections: readonly HelpSection[]): readonly HelpSection[];
}

/** `ctrl-o`, as the terminal sends it: the control byte reads as `o` held with ctrl, and no text box
 * takes it as text or an edit command. */
const isDebugKey = (input: Key): boolean => input.ctrl && !input.alt && input.text === "o";

/** The key the remark's composer reads as a line: its own `enter`, which `shift-enter` stands for —
 * the box's `enter` is the one that writes the comment. */
const LINE_KEY: Key = { name: "enter", text: "", base: "enter", event: "press", ctrl: false, alt: false, shift: false, alone: true };

/** `shift-enter`, the chord that starts a line in the remark. A terminal with the kitty keyboard
 * protocol sends it as `newline` held with shift, which `matchesShortcut` does not name, and a key
 * pressed as `shift+enter` is the other spelling of the one chord. */
const startsLine = (input: Key): boolean => matchesShortcut(input, "shift+enter") || (input.name === "newline" && input.shift);

/** `value` kept between `least` and `most`, however far apart a small frame leaves them. */
const within = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, Math.max(least, most)));

/** The frame as `ctrl-o` froze it: the cells the owner is describing, kept so a tick can draw them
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

/** The Debug comment flow: freezing the frame, pointing the rectangle, writing the remark, saving the
 * file and the saved popup, with the trail of the steps that led there. */
export function debugSession(host: DebugHost, run: DebugRun): DebugSession {
  /** Until when the popup says the last Debug comment was saved, as `y`'s says what it copied. */
  let saved: number | null = null;
  /** The Debug comment being written, and the frame it was opened over: both null outside one. */
  let remark: Composing | null = null;
  let frozen: Cells | null = null;
  /** Whether the owner is pointing at what the comment is about: the mode `ctrl-o` opens before the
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
  /** Whether pointing's own `?` box holds the keys over the frozen frame. */
  let pointHelp = false;
  /** Where the `?` box is scrolled, for a terminal too short to hold it whole. */
  const helpView: HelpView = { top: 0, max: 0, page: 1 };
  /** The composer's box as it stands over the frozen frame, for the comment it writes. */
  let remarkPane: EncodedPane | null = null;
  /** The top bar's corner and the footer's keys as the frame the comment describes drew them: the
   * composer covers both, so the file keeps the frame they belong to. */
  let frozenCorner: string | null = null;
  let frozenFoot = "";
  /** The steps that led here, in Debug mode only, and the screen each one left on top. */
  const trail: TrailStep[] = [];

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
    pointHelp = false;
    host.restoreHelp(frozenHelp);
    frozenHelp = false;
    host.follow();
  }

  /** `ctrl-o` in Debug mode: starts pointing at the frozen frame, or throws the Debug comment being
   * pointed at or written away. A box with no room draws nothing and holds no keys, so the key is no
   * one's there — as the `?` box and the Note composer are when their box has no room. */
  function debugKey(frame: Frame): boolean {
    if (pointing || remark !== null) {
      endDebug();
      return true;
    }
    if (remarkBox(bodyOf(commentRect(frame))) === null) return false;
    const helpOpen = host.takeHelp();
    frozen = freezeFrame(frame);
    // The comment describes the frame it was opened over, whose corner and footer the boxes over it
    // take over: they are kept with the remark's own box when it is written.
    frozenCorner = host.corner();
    // The `?` box's own footer says its keys in prose, so the set it draws is the one written here.
    frozenFoot = helpOpen ? HELP_KEYS : keysOf(host.footWords());
    // The box is part of the picture the comment froze: pointing closes it so it holds no key, and
    // the comment's `?` lists the pointing's own keys instead.
    frozenHelp = helpOpen;
    pointing = true;
    picked = null;
    anchor = null;
    pointHelp = false;
    host.follow();
    return true;
  }

  /**
   * A key while the owner points at the frame: the mouse or the keys set the rectangle, `enter` moves
   * on to the remark with or without one, `esc` or `ctrl-o` throw the comment away, and `?` opens the
   * box that names these keys. Pointing holds every key, so nothing typed reaches the frame it froze.
   */
  function pointKey(input: Key, frame: Frame): boolean {
    // A box the owner opened over the frozen frame holds the keys, as the `?` box does everywhere.
    if (pointHelp) {
      if (input.name === "escape" || (!input.ctrl && !input.alt && input.text === "?")) pointHelp = false;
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
      host.quit();
      return true;
    }
    if (!input.ctrl && !input.alt && input.text === "?") {
      pointHelp = true;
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
    host.follow();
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
      host.quit();
      return true;
    }
    if (remark !== null) composeKey(remark, input);
    return true;
  }

  /** Writes the Debug comment the composer holds, and says so in the popup `y`'s answers use. */
  function saveRemark(frame: Frame): void {
    const writing = remark;
    if (writing === null) return;
    const picture = frozen;
    const at = new Date(host.clock()).toISOString();
    const id = shortId();
    const settings = run.settings();
    // The comment's term and chrome are the frame it describes, not a terminal resized since: the
    // panes the screens encoded are that frozen frame's shape, so its boxes are too.
    const described: Rect =
      picture === null
        ? frame.rect
        : { x: frame.rect.x, y: frame.rect.y, columns: picture.columns, rows: picture.rows };
    const [bar, , , foot] = split(described, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
    // What each screen says of itself, and what the screen on top drew: a screen under it is not on
    // screen, so only the one on top has panes to write.
    const { stack: encoded, crumb } = host.describe();
    const right = [DEBUG_MARK, frozenCorner].filter((each) => each !== null && each !== "").join(" · ");
    const help = host.helpPane();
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
        encodedPane("top", bar, { rows: [[crumb, ...(right === "" ? [] : [right])]] }),
        ...(encoded.at(-1)?.panes ?? []),
        ...(help === null ? [] : [help]),
        ...(remarkPane === null ? [] : [remarkPane]),
        encodedPane("foot", foot, { keys: frozenFoot }),
      ],
    };
    try {
      run.sink(debugFileName(at, id), JSON.stringify(comment));
    } catch (error) {
      // The write failed — the folder the store lives in is not writable, or the disk is full. The box
      // stays open with the reason on its border, and the remark the owner wrote is still theirs.
      writing.error = wordsOf(error);
      return;
    }
    endDebug();
    saved = host.clock() + COPIED_MS;
  }

  const ownsKey = (input: Key): boolean => isDebugKey(input) || pointing || remark !== null;

  return {
    ownsKey,
    key: (input, frame) => {
      if (isDebugKey(input)) return debugKey(frame);
      if (pointing) return pointKey(input, frame);
      if (remark !== null) return remarkKey(input, frame);
      return false;
    },
    record: (input, screenKind) => {
      const action = actionOf(input);
      if (action === null) return;
      trail.push([action, screenKind]);
      if (trail.length > TRAIL_LENGTH) trail.splice(0, trail.length - TRAIL_LENGTH);
    },
    wantsMouse: () => pointing,
    draw: (frame) => {
      if (frozen === null) return false;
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
      const [, frozenBody, , frozenFootRow] = split(visible, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
      const box = remark === null ? null : remarkBox(frozenBody);
      if (remark !== null && box === null) {
        // The terminal shrank past the room a box needs: it draws nothing, so it holds no keys and
        // the comment goes with it, as the Note composer's does.
        endDebug();
        return false;
      }
      // The box's footer is its own keys, and the frozen row under them is not: the row starts
      // clear. The box takes the keys, and no pane is drawn in this pass, so the frame it stands
      // over is the picture the owner is pointing at or writing about.
      clearRow(frame, frozenFootRow);
      if (remark !== null && box !== null) {
        coverPanes(frame);
        drawComposer(frame, box, remark, DEBUG_PLACEHOLDER);
        drawFooter(frame, frozenFootRow, DEBUG_FOOTER, null);
        remarkPane = encodedPane("remark", box, { bd: "s", t: DEBUG_TITLE });
      } else {
        drawFooter(frame, frozenFootRow, pointHelp ? HELP_FOOTER : POINT_FOOTER, null);
        if (pointHelp) {
          coverPanes(frame);
          drawHelp(frame, frozenBody, POINT_TITLE, POINT_HELP, helpView);
        }
      }
      return true;
    },
    drawSaved: (frame, body, now) => {
      if (saved !== null && now >= saved) saved = null;
      if (saved !== null) drawPopup(frame, body, DEBUG_TITLE, DEBUG_SAVED);
    },
    helpSections: (sections) => {
      const entry: HelpEntry = [DEBUG_KEY, DEBUG_HELP];
      if (!sections.some((section) => section.name === EVERYWHERE)) return [{ name: EVERYWHERE, entries: [entry] }, ...sections];
      return sections.map((section) => (section.name === EVERYWHERE ? { name: section.name, entries: [...section.entries, entry] } : section));
    },
  };
}
