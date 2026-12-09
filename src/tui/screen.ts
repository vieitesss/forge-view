// What the app needs from any screen: what it is called on the breadcrumb, what it draws, what a
// key does, and how it says so. Home is the first screen; Repository view, Item page, Diff and
// Search follow it, and a screen can wrap a pure view that draws into a rect and answers keys.

import type { Frame, Key, Rect } from "tui";

/** Where a key sends the navigation stack: one screen on top of it, past it, or off it. */
export type Intent =
  | { kind: "push"; screen: Screen }
  | { kind: "replace"; screen: Screen }
  | { kind: "pop" };

/** One line of the `?` overlay: the keys, and what they do on this screen. */
export type HelpEntry = readonly [shortcut: string, meaning: string];

/**
 * A screen of the TUI. The app draws the chrome around it — the top bar, the rule, the footer and
 * the help box — and keeps the keys every screen answers: `q`, `ctrl-c`, `?`, `esc` popping the
 * stack, and the warning a second front end earned. A screen owns its body and its own keys.
 */
export interface Screen {
  /** The breadcrumb segments this screen adds, innermost last: `Home`, `owner/name`, `#314`. */
  breadcrumb(): readonly string[];
  /**
   * Draws the body, between the top bar and the rule, and says what the top-right corner reads
   * about what it drew: the data's age, or null for no corner at all.
   */
  draw(frame: Frame, rect: Rect): string | null;
  /** Applies one key: whether it did something, or where the navigation stack goes next. */
  key(key: Key, frame: Frame): boolean | Intent;
  /** What the footer says this screen's own keys do. The app adds the keys every screen answers. */
  hints(): string;
  /** Every key this screen answers, for `?`. */
  help(): readonly HelpEntry[];
  /** Stops what the screen holds, if anything. */
  stop?(): void;
}
