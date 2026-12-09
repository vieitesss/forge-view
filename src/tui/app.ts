// The TUI's process: one Home screen on the store the website uses, redrawn on the clock so ages
// and the poller's work show without a key. src/tui/home.ts draws the screen; this module is the
// frame around it, and the only place that talks to the terminal.

import { runApp, type Frame, type Key } from "tui";

import { homeScreen, type HomeDeps } from "./home.ts";

/** How often the screen reads the store again: ages tick, and the poller's writes arrive. */
export const REDRAW_MS = 2000;

/** Starts a repeating tick and returns its cancel; injected so a test never waits. */
export type SetTimer = (tick: () => void, everyMs: number) => () => void;

const setIntervalTimer: SetTimer = (tick, everyMs) => {
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
};

export interface TuiDeps extends Omit<HomeDeps, "open" | "quit" | "redraw"> {
  /** Opens an Item on GitHub; defaults to the owner's browser. */
  open?: (url: string) => void;
  /** Ends the app. Defaults to stopping the redraw, which is what a test wants. */
  quit?: () => void;
  /** How often the screen reads the store again. */
  everyMs?: number;
  setTimer?: SetTimer;
}

/** What the TUI is made of, apart from the terminal: what it draws, what a key does, how it stops. */
export interface TuiParts {
  view(frame: Frame): void;
  key(key: Key, frame: Frame): boolean;
  /** Stops the redraw. The terminal is the caller's. */
  stop(): void;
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
  let redraw = (): void => {};
  let stopped = false;
  const timer = (deps.setTimer ?? setIntervalTimer)(() => redraw(), deps.everyMs ?? REDRAW_MS);
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    timer();
  };
  const screen = homeScreen({
    ...deps,
    open: deps.open ?? openInBrowser,
    quit: deps.quit ?? stop,
    redraw: () => {
      if (!stopped) redraw();
    },
  });
  return {
    view: (frame) => {
      redraw = frame.redraw;
      screen.draw(frame);
    },
    key: (key, frame) => screen.key(key, frame),
    stop,
  };
}

/** Runs Home in the terminal until the owner quits, and reports the exit code. */
export async function runTui(deps: TuiDeps): Promise<number> {
  let quit = (): void => {};
  const parts = tuiParts({ ...deps, quit: () => quit() });
  const app = runApp({ view: parts.view, keys: parts.key });
  quit = () => app.stop();
  const code = await app.done();
  parts.stop();
  return code;
}
