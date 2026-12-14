// Debug mode's own vocabulary: the words the app says in it, the trail a Debug comment carries of the
// steps that led to it, the kind of screen each of those steps left on top, the settings the store
// keeps between runs, and the file a saved comment is written to. The interaction itself — freezing
// the frame, the composer, the file's write — belongs to `src/tui/app.ts` and `src/main.ts`.

import type { Key } from "tui";

import type { Store } from "../store/index.ts";
import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, DIFF_VIEW_SETTING, DIFF_WRAP_SETTING } from "./diff-view.ts";
import { SPLIT_DEFAULT, SPLIT_SETTING } from "./item-view.ts";
import type { Screen } from "./screen.ts";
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
 * written: the hints the Note composer has, in the words this box means. */
export const DEBUG_FOOTER = "enter save · alt-enter new line · esc cancel";
export const DEBUG_SAVED = "saved";

/** What an empty composer says where the remark would start: what a Debug comment is most useful
 * with, for the layout problems a remark alone describes badly. */
export const DEBUG_PLACEHOLDER = "draw a rectangle for layout problems";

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

/** The kinds the trail names a screen by, read off the name it gives itself for `?`. */
const KIND_OF_TITLE: ReadonlyMap<string, string> = new Map([
  ["Home", "home"],
  ["Repository view", "repo"],
  ["Search", "search"],
]);

/**
 * The kind of screen `screen` is, as the trail and the file's `stack` will write it: `home`, `repo`,
 * `search`, or `item` for the pages of an Item and every tab of one.
 *
 * A Screen names itself for `?` — `Keys on Home`, `Keys on the Diff` — and not yet for a file: the
 * member that will encode one is the next Item's, so this reads the kind off that name. Every screen
 * the TUI has that is not one of the three named kinds is an Item page's tab, so the fallback is the
 * app's own shape and not a guess.
 */
export function screenKind(screen: Pick<Screen, "helpTitle">): string {
  const named = screen.helpTitle().replace(/^Keys on (?:the )?/, "");
  return KIND_OF_TITLE.get(named) ?? "item";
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
