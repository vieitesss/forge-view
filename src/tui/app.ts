// The TUI's process: a navigation stack of screens over the store the website uses, redrawn on the
// clock so ages and the poller's work show without a key. src/tui/screen.ts is what a screen is,
// src/tui/home.ts the first one; this module is the frame around them — the chrome, the keys every
// screen answers, the stack that `enter` pushes and `esc` pops — and the only place that talks to
// the terminal.

import { runApp, split, type Frame, type Key, type Rect } from "tui";

import { drawFooter, drawHelp, drawRule, drawTopBar } from "./chrome.ts";
import { homeScreen, type HomeDeps } from "./home.ts";
import type { HelpEntry, Intent, Screen } from "./screen.ts";

/** How often the screen reads the store again: ages tick, and the poller's writes arrive. */
export const REDRAW_MS = 2000;

/** Starts a repeating tick and returns its cancel; injected so a test never waits. */
export type SetTimer = (tick: () => void, everyMs: number) => () => void;

const setIntervalTimer: SetTimer = (tick, everyMs) => {
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
};

export interface TuiDeps extends Omit<HomeDeps, "open" | "redraw"> {
  /** Opens an Item on GitHub; defaults to the owner's browser. */
  open?: (url: string) => void;
  /** Ends the app. Defaults to stopping the redraw, which is what a test wants. */
  quit?: () => void;
  /** How often the screen reads the store again. */
  everyMs?: number;
  setTimer?: SetTimer;
  /** The sentence a second front end on this store earned, until the first key dismisses it. */
  warning?: string | null;
}

/** What the TUI is made of, apart from the terminal: what it draws, what a key does, how it stops. */
export interface TuiParts {
  view(frame: Frame): void;
  key(key: Key, frame: Frame): boolean;
  /** Stops the redraw. The terminal is the caller's. */
  stop(): void;
}

/** What the stack needs besides its screens: how the app ends, and the warning it opens with. */
export interface StackDeps {
  /** Ends the app: `q` on Home, `ctrl-c` anywhere. */
  quit: () => void;
  /** The sentence a second front end on this store earned, until the first key dismisses it. */
  warning?: string | null;
}

/** The screens from Home up, and what the app draws and answers for all of them. */
export interface ScreenStack {
  /** Draws the chrome, the screen on top, and the help box when it is open. */
  view(frame: Frame): void;
  /** Applies one key anywhere: true when it did something. */
  key(key: Key, frame: Frame): boolean;
  /** The screens from Home up, innermost last: what the breadcrumb draws. */
  screens(): readonly Screen[];
  /** Stops what every screen on the stack holds. */
  stop(): void;
}

/**
 * The frame around a stack of screens: Home at the bottom, whatever `enter` pushed on top. The
 * chrome it draws and the keys it answers belong to no screen: `q`, `ctrl-c`, `?`, `esc` and `h`
 * popping, and the warning a second front end earned, which the first key dismisses.
 */
export function screenStack(home: Screen, deps: StackDeps): ScreenStack {
  const stack: Screen[] = [home];
  let warning = deps.warning ?? null;
  let help = false;
  const top = (): Screen => stack[stack.length - 1]!;

  /** Pops one screen; false on Home, which has nowhere to go back to. */
  function back(): boolean {
    if (stack.length < 2) return false;
    stack.pop()?.stop?.();
    return true;
  }

  function go(intent: Intent): void {
    if (intent.kind === "pop") {
      back();
      return;
    }
    if (intent.kind === "replace") stack.pop()?.stop?.();
    stack.push(intent.screen);
  }

  /** The keys every screen answers: `q` backs or quits, and `ctrl-c` always quits. */
  const globalHelp = (): readonly HelpEntry[] =>
    stack.length > 1
      ? [
          ["? esc", "close these keys"],
          ["q", "back"],
          ["ctrl-c", "quit"],
        ]
      : [
          ["? esc", "close these keys"],
          ["q ctrl-c", "quit"],
        ];

  return {
    view: (frame) => {
      const [bar, body, rule, foot] = split(frame.rect, "rows", [1, -1, 1, 1]) as [Rect, Rect, Rect, Rect];
      const screen = top();
      // The body says how old the data it drew is; the corner is about what is on screen.
      const corner = screen.draw(frame, body);
      drawTopBar(frame, bar, stack.flatMap((each) => each.breadcrumb()), corner);
      drawRule(frame, rule);
      drawFooter(frame, foot, `${screen.hints()} · ? keys · ${stack.length > 1 ? "q back" : "q quit"}`, warning);
      if (help) drawHelp(frame, [...screen.help(), ...globalHelp()]);
    },
    key: (input, frame) => {
      // The first key after a second front end's warning only dismisses the warning.
      if (warning) {
        warning = null;
        return true;
      }
      if (help) {
        if (input.name === "escape" || input.text === "?") help = false;
        return true;
      }
      if (input.ctrl && input.text === "c") {
        deps.quit();
        return true;
      }
      // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
      const plain = !input.ctrl && !input.alt && input.alone;
      if (plain && input.text === "q") {
        if (!back()) deps.quit();
        return true;
      }
      if (input.name === "escape" || (plain && input.text === "h")) return back();
      if (plain && input.text === "?") {
        help = true;
        return true;
      }
      const step = top().key(input, frame);
      if (typeof step === "boolean") return step;
      go(step);
      return true;
    },
    screens: () => stack,
    stop: () => {
      for (const screen of stack) screen.stop?.();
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
  const stack = screenStack(
    homeScreen({
      store,
      poller,
      clock,
      open: deps.open ?? openInBrowser,
      redraw: () => {
        if (!stopped) redraw();
      },
    }),
    { quit: deps.quit ?? halt, warning: deps.warning ?? null },
  );
  return {
    view: (frame) => {
      redraw = frame.redraw;
      stack.view(frame);
    },
    key: (key, frame) => stack.key(key, frame),
    stop: halt,
  };
}

/** Runs the screens in the terminal until the owner quits, and reports the exit code. */
export async function runTui(deps: TuiDeps): Promise<number> {
  let quit = (): void => {};
  const parts = tuiParts({ ...deps, quit: () => quit() });
  const app = runApp({ view: parts.view, keys: parts.key });
  quit = () => app.stop();
  const code = await app.done();
  parts.stop();
  return code;
}
