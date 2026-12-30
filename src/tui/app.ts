// The TUI's process: a navigation stack of screens over the store, redrawn on the
// clock so ages and the poller's work show without a key. src/tui/screen.ts is what a screen is,
// src/tui/home.ts the first one; this module is the frame around them — the chrome, the keys every
// screen answers, the stack that `enter` pushes and `esc` pops — and the only place that talks to
// the terminal.

import { constants } from "node:os";

import { matchesShortcut, runApp, split, text, truncate, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { GhTransport } from "../github/index.ts";
import { defaultTransport, updatePullRequestBranch } from "../github/index.ts";
import type { Poller } from "../poller/index.ts";
import { COPIED_MS, HELP_FOOTER, commonHints, coverPanes, drawCopied, drawFooter, drawHelp, drawNotice, drawRule, drawTopBar, footerHints, helpBox, keyHelp, resetPanes, type HelpView, type Notice } from "./chrome.ts";
import { DEBUG_MARK, debugSession, tuiSettings, wordsOf, type DebugSink } from "./debug.ts";
import { encodedPane, keySet, type EncodedPane } from "./encode.ts";
import { homeScreen, type HomeDeps } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { openLocalBranch } from "./local-view.ts";
import { followBackground, followScheme, palette, schemeNotices } from "./palette.ts";
import { type HomePoller, type Intent, type ItemOpener, type LocalBranchOpener, type Screen, type ScreenDeps } from "./screen.ts";
import { searchScreen } from "./search-screen.ts";

/** How often the screen reads the store again: ages tick, and the poller's writes arrive. */
export const REDRAW_MS = 2000;

/** Starts a repeating tick and returns its cancel; injected so a test never waits. */
export type SetTimer = (tick: () => void, everyMs: number) => () => void;

const setIntervalTimer: SetTimer = (tick, everyMs) => {
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
};

export interface TuiDeps extends Omit<HomeDeps, "open" | "redraw" | "item" | "localBranch" | "poller"> {
  /** The poller: the per-Item refreshes the Item page starts, the Local snapshot the Local branch
   * page subscribes to, from Home the ask for the repositories the store has never fetched, and
   * the schedule `runTui` starts once the first frame is drawn. */
  poller: HomePoller & Pick<Poller, "start" | "refreshItem" | "refreshLocal" | "watchLocalBranch" | "localStatus" | "subscribeLocalChanges">;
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

/** The app's one timed notice: what a key earned, until its time is up or the next key clears it. */
export interface NoticeSlot {
  current(): Notice | null;
  emit(notice: Notice): void;
  clear(): void;
}

/** A slot for the app's one timed notice: screens hand one over, and the app draws the newest. */
export function createNoticeSlot(): NoticeSlot {
  let notice: Notice | null = null;
  return {
    current: () => notice,
    emit: (next) => {
      notice = next;
    },
    clear: () => {
      notice = null;
    },
  };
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
  /** The timed notice slot screens emit into; absent, the stack keeps one of its own. */
  notices?: NoticeSlot;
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
  /** Gives the mouse back if the terminal is reporting it; the next frame asks again if the screen
   * on top wants it. */
  releaseMouse(): void;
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
  const notices = deps.notices ?? createNoticeSlot();
  let stopped = false;
  let warning = deps.warning ?? null;
  let help = false;
  /** Where the `?` box is scrolled, for a terminal too short to hold it whole. */
  const helpView: HelpView = { top: 0, max: 0, page: 1 };
  /** The last frame's failure, until a frame draws itself again: what the body says meanwhile. */
  let failure: string | null = null;
  /** What `y` last copied, when it did, and until when the popup says so. */
  let copied: { url: string; until: number; at: number } | null = null;
  /** The `?` box's pane as the last draw put it up, and null while it is closed or has no room. */
  let helpPane: EncodedPane | null = null;
  /** The top bar's corner and the footer's keys as the last draw put them. */
  let corner: string | null = null;
  let footWords = "";
  /** Whether the terminal is reporting the mouse for the screen on top, and how to ask it. */
  let reporting = false;
  const report = deps.mouse ?? reportMouse;
  const top = (): Screen => stack[stack.length - 1]!;
  const debug =
    deps.debug === undefined
      ? null
      : debugSession(
          {
            clock: deps.clock,
            quit: deps.quit,
            describe: () => {
              const encoded = stack.map((each) => each.encode());
              return { stack: encoded, crumb: crumbTrail(stack).join(" › ") };
            },
            topKind: () => top().encode().stack.s,
            corner: () => corner,
            footWords: () => footWords,
            helpPane: () => helpPane,
            takeHelp: () => {
              const open = help;
              help = false;
              return open;
            },
            restoreHelp: (open) => {
              help = open;
            },
            follow: () => follow(),
          },
          { sink: deps.debug.sink, settings: deps.debug.settings },
        );

  /** Asks the terminal for the mouse, or gives it back. While the owner points, the comment needs the
   * reports even on a screen that never asks for them — the drag is what the rectangle starts as —
   * and the rest of the time the screen on top says: a screen that draws its body another way, or
   * leaves the stack, gives the owner the terminal's own selection back. */
  function follow(): void {
    const wanted = (debug?.wantsMouse() ?? false) || (top().wantsMouse?.() ?? false);
    if (wanted === reporting) return;
    reporting = wanted;
    report(wanted);
  }

  function releaseMouse(): void {
    if (!reporting) return;
    reporting = false;
    report(false);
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
      const at = deps.clock();
      copied = { url: intent.url, until: at + COPIED_MS, at };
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
    // Any key that is not the mouse ends the divider drag the screen on top holds, and forgets its
    // first click, before Debug's `ctrl-o` or the `?` box answers it ahead of the screen.
    if (input.name !== "mouse") top().forgetMouse?.();
    // `ctrl-o` is the app's in Debug mode, before the screen on top or any box of its own sees it:
    // it works over everything, a field being typed in included, and the comment's own composer takes
    // it as the way out.
    if (debug !== null && debug.ownsKey(input)) return debug.key(input, frame);
    if (help) {
      if (input.name === "escape" || input.text === "?") help = false;
      else keyHelp(helpView, input);
      return true;
    }
    // The screen on top sees every key first: one typing in a field, or holding a confirm open,
    // must not have `q`, `h`, `?`, `esc` or `ctrl-c` answered for it. The app answers those only
    // when the screen says the key did nothing.
    const answering = top();
    // A key the screen sees puts the last timed notice away; a key that earns a new one hands it
    // back through the emitter before it answers. A mouse report the screen leaves alone keeps it:
    // it can be the words of a question that is still up.
    const shown = input.name === "mouse" ? notices.current() : null;
    notices.clear();
    // A key that throws — a screen reading the store that just failed under it — answered
    // nothing: the frame says what happened, and the app still answers the keys below.
    let step: boolean | Intent | Promise<boolean | Intent> = false;
    try {
      step = answering.key(input, frame);
    } catch (error) {
      failure = wordsOf(error);
      deps.redraw?.();
    }
    if (step === false && shown !== null) notices.emit(shown);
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
      // it was frozen on, so the poll cannot move what the owner is describing. Over them the Debug
      // session draws the rectangle, the footer's keys and the box that holds the keys, which is the
      // `?` box while pointing and the composer while writing.
      // A frozen frame can be the one that resumes a ctrl-z, so it asks for the mouse too.
      if (debug?.draw(frame) === true) return follow();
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
      const sections = help ? (debug?.helpSections(screen.help()) ?? screen.help()) : [];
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
      // The tick that redraws for the corner's age retires `y`'s popup and the app's timed notice
      // too: they raise no timer, and neither does the one a saved Debug comment leaves.
      const now = deps.clock();
      if (copied && now >= copied.until) copied = null;
      const notice = notices.current();
      if (notice !== null && notice.until !== null && now >= notice.until) notices.clear();
      const timed = notice !== null && notice.until !== null && now < notice.until ? notice : null;
      // One popup at a time: the newest of `y`'s copy and the app's timed notice wins.
      if (timed !== null && (copied === null || timed.at >= copied.at)) drawNotice(frame, body, timed);
      else if (copied) drawCopied(frame, body, copied.url);
      debug?.drawSaved(frame, body, now);
      drawTopBar(frame, bar, crumbTrail(stack), corner, debug === null ? null : DEBUG_MARK);
      drawRule(frame, rule);
      // A screen that says its whole footer is drawn as it wrote it: the app adds nothing to it.
      // While the `?` box is open the footer is the box's own keys: the screen behind it is not
      // what the keys reach.
      const own = screen.footer?.(foot.columns) ?? null;
      const hints = help
        ? HELP_FOOTER
        : (own ??
          footerHints(
            screen.hints(),
            commonHints(stack.length > 1 ? "q back" : "q quit", debug !== null),
            foot.columns,
            screen.pinnedHints?.() ?? [],
          ));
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
      const debugStep = debug !== null && debug.ownsKey(input);
      const done = answer(input, frame);
      if (debug !== null && !debugStep) debug.record(input, top().encode().stack.s);
      return done;
    },
    screens: () => stack,
    releaseMouse,
    stop: () => {
      stopped = true;
      for (const screen of stack) screen.stop?.();
      // The app is giving the terminal back: the mouse goes with it.
      releaseMouse();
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
  let stopLocal: (() => void) | undefined;
  const timer = (deps.setTimer ?? setIntervalTimer)(() => redraw(), deps.everyMs ?? REDRAW_MS);
  const halt = (): void => {
    if (stopped) return;
    stopped = true;
    timer();
    stopLocal?.();
    stopLocal = undefined;
    stack.stop();
  };
  /** Asks for another frame, unless the app has stopped: work a key started lands after the key. */
  const redrawNow = (): void => {
    if (!stopped) redraw();
  };
  // A Local snapshot reaching the poller redraws Home without waiting for the age tick, as the
  // GitHub writes the screens already wake for do.
  stopLocal = poller.subscribeLocalChanges(() => redrawNow());
  const notices = createNoticeSlot();
  const common: ScreenDeps & { poller: HomePoller } = { store, poller, clock, open: deps.open ?? openInBrowser, redraw: redrawNow, emitNotice: notices.emit, githubTransport: deps.githubTransport };
  // The Item page every list pushes, built once: it reads the poller's per-Item refresh and writes
  // the branch through src/github's Update branch.
  const transport = deps.githubTransport ?? defaultTransport;
  const itemDeps = { ...common, poller, githubTransport: transport, updateBranch: (repo: string, number: number) => updatePullRequestBranch(transport, repo, number) };
  const item: ItemOpener = (repo, number) => itemScreen(itemDeps, repo, number);
  const localDeps = { ...common, poller };
  const localBranch: LocalBranchOpener = (repo, branch) => {
    const found = poller
      .localStatus()
      .flatMap((status) => status.branches)
      .find((each) => each.repository === repo && each.branch === branch);
    // A prunable worktree has no readable gitdir: no Local branch page opens on it.
    if (found?.prunable === true) return null;
    return openLocalBranch(localDeps, repo, branch);
  };
  const stack = screenStack(homeScreen({ ...common, item, localBranch }), {
    quit: deps.quit ?? halt,
    warning: deps.warning ?? null,
    clock,
    mouse: deps.mouse,
    // `/` opens Search over the screen on top, as `?` opens the keys over it.
    search: (under) => searchScreen({ ...common, localBranch, item, githubTransport: deps.githubTransport }, under),
    redraw: redrawNow,
    notices,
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
      // back. The mouse and the scheme mode go back with the terminal, so no mouse code or notice of
      // a theme change is typed into the shell that holds it while the app is stopped; the frame
      // after the resume asks for them again.
      if (matchesShortcut(key, "ctrl+z")) {
        suspended = true;
        stack.releaseMouse();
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

/** Runs the screens in the terminal until the owner quits, the terminal goes away or a signal ends
 * the app, and reports the exit code. */
export async function runTui(deps: TuiDeps): Promise<number> {
  let quit = (): void => {};
  const parts = tuiParts({ ...deps, quit: () => quit() });
  let signalled: (code: number) => void = () => {};
  const signal = new Promise<number>((resolve) => (signalled = resolve));
  const app = runApp({
    view: parts.view,
    keys: parts.key,
    // `tui` calls this on SIGHUP, SIGTERM and the like, with the terminal given back, and exits when
    // it settles: it never does, so the caller still stops the poller and closes the store.
    onSignal: (name) => {
      signalled(constants.signals[name] + 128);
      return new Promise<void>(() => {});
    },
  });
  quit = () => app.stop();
  // A terminal that is gone fails `setRawMode` with EIO, as an `error` of stdin. With nothing
  // listening it threw halfway through `tui` giving the terminal back, and the process stayed, deaf
  // to every later signal.
  process.stdin.on("error", () => {});
  // The terminal can go away with no SIGHUP to this process, as when the shell it ran from leads the
  // session.
  if (process.stdin.isTTY) process.stdin.once("end", () => app.stop());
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
  const code = await Promise.race([app.done(), signal]);
  if (terminal) {
    process.stdin.off("data", onNotice);
    process.stdout.write(ASK_SCHEME_OFF);
  }
  parts.stop();
  return code;
}
