// What the app needs from any screen: what it is called on the breadcrumb, what it draws, what a
// key does, and how it says so. Home is the first screen; Repository view, Item page, Diff and
// Search follow it, and a screen can wrap a pure view that draws into a rect and answers keys.

import type { Frame, Key, Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";

/** What a key tells the app, when it does something the screen cannot do alone. */
export type Intent =
  /** Puts this screen on top of the stack, over the one on top now. */
  | { kind: "push"; screen: Screen }
  /** Puts this screen in place of the one on top now, which it retires. */
  | { kind: "replace"; screen: Screen }
  /** Goes back to the screen under this one: Home has nowhere to go back to. */
  | { kind: "pop" }
  /** Says `y` copied this URL: the app draws the popup and retires it on its redraw tick. */
  | { kind: "copied"; url: string };

/**
 * What a tab's own key tells its page: it opens or copies the URL the cursor is on, or puts the Item
 * the cursor names on the stack. The page does it, as it does every `Intent`.
 */
export type PaneIntent =
  | { kind: "open" | "copied"; url: string }
  /** The Item a Link, or any row that names one, puts on top of the page now. */
  | { kind: "push"; repo: string; number: number };

/** One line of the `?` overlay: the keys, and what they do on this screen. */
export type HelpEntry = readonly [shortcut: string, meaning: string];

/**
 * One named group of the `?` overlay: the heading the box draws over it (`Everywhere`, `Diff, tree
 * focused`) and the keys under it. A screen's help is a list of these, in the keymap's order, so the
 * box can stack the sections in a column or run them into two.
 */
export interface HelpSection {
  name: string;
  entries: readonly HelpEntry[];
}

/** The section every screen's help opens with: the keys that reach past the screen, worded as the
 * screen's own keys are. */
export const EVERYWHERE = "Everywhere";

/**
 * Opens an Item's page, `repo#number`, over the screen that lists it: the app builds that page once
 * — it holds the branch write and the Item fetch no list needs — and hands it to every screen whose
 * keys open an Item.
 */
export type ItemOpener = (repo: string, number: number) => Screen;

/**
 * The poller a screen that fills what nothing has cached holds: the reads every screen makes, and
 * the ask for the repositories the store has never fetched, which the poller starts itself, off
 * the asking frame's turn.
 */
export type RefreshPoller = Pick<Poller, "status" | "refreshRepo" | "refreshMissing">;

/** What every screen on the stack needs to draw itself and answer keys: the store the front ends
 * share, the poller that keeps it fresh, the clock, how to open a browser, and how to ask for
 * another frame. Home and the Repository view take these and nothing more; a screen that holds a
 * repository, an Item or a Diff adds what it shows. */
export interface ScreenDeps {
  store: Store;
  poller: Pick<Poller, "status" | "refreshRepo">;
  clock: Clock;
  /** Opens an Item on GitHub; injected so a test never opens a browser. */
  open: (url: string) => void;
  /** Asks for another frame once work a key started has landed. */
  redraw: () => void;
}

/**
 * A screen of the TUI. The app draws the chrome around it — the top bar, the rule, the footer and
 * the help box — and keeps the keys every screen answers: `?` for the help box, `q`, `h` and `esc`
 * popping the stack, `ctrl-c` quitting, the warning a second front end earned, and `y`'s popup. A
 * screen owns its body and its own keys.
 */
export interface Screen {
  /** The breadcrumb segments this screen adds, innermost last: `Home`, `owner/name`, `#314`. */
  breadcrumb(): readonly string[];
  /**
   * Draws the body, between the top bar and the rule, and says what the top-right corner reads
   * about what it drew: the data's age, or null for no corner at all.
   */
  draw(frame: Frame, rect: Rect): string | null;
  /**
   * Applies one key: whether it did something, what the app should do for it, or a promise of
   * either when the key's work lands later — a Track that awaits GitHub before it can say which
   * screen to open. The app applies a late intent only when this screen is still on top when it
   * lands, and redraws afterwards. The screen on top sees every key first — one typing in a field,
   * or holding a confirm open, must not have `q`, `h`, `?`, `esc` or `ctrl-c` answered for it —
   * and the app answers those only when this returns `false`.
   */
  key(key: Key, frame: Frame): boolean | Intent | Promise<boolean | Intent>;
  /** What the footer says this screen's own keys do. The app adds the keys every screen answers. */
  hints(): string;
  /**
   * The whole footer, when this screen says all of it: the app draws these words as they are and
   * appends nothing, not even the keys every screen answers. An open confirm asks its question and
   * nothing else. Absent or null, the app draws `hints()` and the keys it keeps.
   */
  footer?(): string | null;
  /**
   * What the `?` box calls this screen in its title, as the tab row names it: `Keys on the Diff`.
   * A screen whose keys change with the tab it shows names the tab, not the screen.
   */
  helpTitle(): string;
  /** Every key this screen answers, for `?`, in named sections: the keys every screen answers come
   * first, under `Everywhere`, then the screen's own. */
  help(): readonly HelpSection[];
  /**
   * Whether this screen wants the terminal's mouse reports. The app asks the screen on top after
   * every frame it draws, and asks the terminal for the mouse only while the answer is yes: the
   * terminal's own text selection is the owner's everywhere else.
   */
  wantsMouse?(): boolean;
  /**
   * Whether this pass draws a box that takes the keys over the screen's panes, as Search, the `?`
   * box and the Links list do. The app tells the panes before it draws them, so none under the box
   * keeps the border that marks the keys, and the box draws heavy in their place. A screen with no
   * box, or whose box is closed, says nothing; a box that takes the keys drawn on panes nothing told
   * is an error.
   */
  coversPanes?(): boolean;
  /** Stops what the screen holds, if anything. */
  stop?(): void;
}
