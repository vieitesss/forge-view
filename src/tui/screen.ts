// What the app needs from any screen: what it is called on the breadcrumb, what it draws, what a
// key does, and how it says so. Home is the first screen; Repository view, Item page, Diff and
// Search follow it, and a screen can wrap a pure view that draws into a rect and answers keys.

import type { Frame, Key, Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { GhTransport } from "../github/index.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import type { Notice } from "./chrome.ts";
import type { DiffScope } from "./diff-scope.ts";
import type { ScreenEncoding } from "./encode.ts";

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
  | { kind: "push"; repo: string; number: number }
  /** What changes the Diff shows, chosen from the History: the whole pull request, or one commit. */
  | { kind: "scope"; scope: DiffScope };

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

/** The keys every page's help lists under `Everywhere`, worded for what its own keys move; `back`
 * names the keys that leave it, and `reload` adds the page's reload key when it has one to offer. */
export const everywhere = (
  scroll: string,
  ends: string,
  { back = "q h esc", reload }: { back?: string; reload?: string } = {},
): readonly HelpEntry[] => [
  ["j k, ↑ ↓", scroll],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["gg / G", ends],
  ["/", "open Search"],
  ...(reload === undefined ? [] : ([["R", reload]] as HelpEntry[])),
  ["?", "this help (? or esc closes it)"],
  [back, "back"],
  ["ctrl-c", "quit"],
];

/**
 * Opens an Item's page, `repo#number`, over the screen that lists it: the app builds that page once
 * — it holds the branch write and the Item fetch no list needs — and hands it to every screen whose
 * keys open an Item.
 */
export type ItemOpener = (repo: string, number: number) => Screen;

/**
 * Opens a Local branch's page, `branch` of `repo`, over the screen that lists it: the app builds
 * that page, which holds the poller and the worktree's git reads no list needs, and returns null
 * for a prunable worktree, whose gitdir is gone, so no page can run git in it.
 */
export type LocalBranchOpener = (repo: string, branch: string) => Screen | null;

/**
 * The poller a screen that fills what nothing has cached holds: the reads every screen makes, and
 * the ask for the repositories the store has never fetched, which the poller starts itself, off
 * the asking frame's turn.
 */
export type RefreshPoller = Pick<
  Poller,
  "status" | "refreshRepo" | "refreshMissing" | "backOff" | "watchDefaultBranch"
>;

/** What Home reads from the poller: its GitHub status and, when the poller holds one, the Local
 * snapshot the Local loop keeps in memory. */
export type HomePoller = RefreshPoller & Partial<Pick<Poller, "localStatus">>;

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
  /** The transport a screen's GitHub reads run through; the process's own by default. */
  githubTransport?: GhTransport;
  /** Hands a timed notice to the app: its popup says it until its time is up or the next key. Held
   * notices stay the screen's footer, and a screen built without the app drops the notice. */
  emitNotice?: (notice: Notice) => void;
}

/**
 * A screen of the TUI. The app draws the chrome around it — the top bar, the rule, the footer and
 * the help box — and keeps the keys every screen answers: `?` for the help box, `q`, `h` and `esc`
 * popping the stack, `ctrl-c` quitting, the warning a second front end earned, and `y`'s popup. A
 * screen owns its body and its own keys.
 */
export interface Screen {
  /**
   * The breadcrumb segments this screen adds, innermost last: `Home`, `owner/name`, and an Item's
   * `owner/name#314`. The app shortens that last one to `#314` only under the Repository view of the
   * same repository; anywhere else it stands whole, since nothing below the Item named it.
   */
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
  /** Ends a divider drag this screen holds and forgets the first click a second one would follow:
   * the app calls it before any non-mouse key is answered, including Debug's `ctrl-o` and the `?`
   * box that it answers ahead of the screen. */
  forgetMouse?(): void;
  /** What the footer says this screen's own keys do. The app adds the keys every screen answers. */
  hints(): string;
  /** Entries of `hints()` that must survive narrow widths whole, before the common tail gives way. */
  pinnedHints?(): readonly string[];
  /**
   * What this screen puts in a Debug comment: its own entry in the `stack` — the kind it is and the
   * fields that differ from their defaults — and the panes the last draw put on screen, as the data
   * behind them. It sits beside `draw` because it describes what `draw` showed, and it is required
   * so that a new screen cannot be added without saying how the file writes it.
   */
  encode(): ScreenEncoding;
  /**
   * The whole footer, when this screen says all of it: the app draws these words as they are and
   * appends nothing, not even the keys every screen answers. An open confirm asks its question and
   * nothing else. `columns` is the footer's width, for words that choose what to leave out. Absent or
   * null, the app draws `hints()` and the keys it keeps.
   */
  footer?(columns: number): string | null;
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
  /** Stops what the screen holds, if anything. */
  stop?(): void;
}
