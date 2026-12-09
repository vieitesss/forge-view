import { expect, spyOn, test } from "bun:test";
import { createTestApp, text } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ListedPR } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import { screenStack, tuiParts, type TuiDeps } from "./app.ts";
import { COPIED_MS } from "./chrome.ts";
import type { Screen } from "./screen.ts";

const pr = (number: number): ListedPR => ({
  repo: "acme/busy",
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/acme/busy/pull/${number}`,
  updatedAt: new Date(EPOCH).toISOString(),
  body: "",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
});

/** The parts over an in-memory store, with the repeating redraw handed to the test. */
const parts = (options: { quit?: () => void } = {}) => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  let tick = (): void => {};
  let cancelled = 0;
  const deps: TuiDeps = {
    store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async () => {},
    },
    clock,
    open: () => {},
    quit: options.quit ?? (() => {}),
    setTimer: (each) => {
      tick = each;
      return () => {
        cancelled += 1;
      };
    },
  };
  const built = tuiParts(deps);
  const app = createTestApp({ columns: 120, rows: 16, view: built.view, keys: built.key });
  return { ...built, app, store, clock, tick: () => tick(), cancelled: () => cancelled };
};

test("the timer draws what the poller wrote, without a key", () => {
  const tui = parts();
  tui.store.track("acme/busy");
  tui.store.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [pr(7)],
    openIssues: [],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });

  tui.tick();
  tui.app.settle();

  expect(tui.app.screen().join("\n")).toContain("#7");
});

test("y raises no timer of its own: the tick retires the popup, and stopping leaves nothing pending", () => {
  // Watches only for a timer scheduled by the popup itself: the parts' own tick is injected.
  const timers = spyOn(globalThis, "setTimeout");
  try {
    const tui = parts();
    tui.store.track("acme/busy");
    tui.store.putRepo("acme/busy", {
      repo: "acme/busy",
      url: "https://github.com/acme/busy",
      openPRs: [pr(7)],
      openIssues: [],
      closedPRsLast30Days: [],
      closedLast30Days: [],
    });
    tui.app.settle();
    timers.mockClear();

    tui.app.press("y");
    expect(tui.app.screen().join("\n")).toContain("Copied https://github.com/acme/busy/pull/7");

    tui.clock.advance(COPIED_MS);
    tui.tick();
    tui.app.settle();
    tui.stop();

    expect(tui.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
    expect(tui.app.screen().join("\n")).not.toContain("Copied");
    expect(timers).not.toHaveBeenCalled();
  } finally {
    timers.mockRestore();
  }
});

test("q ends the app through the quit it was handed", () => {
  let quits = 0;
  const tui = parts({ quit: () => (quits += 1) });

  tui.app.press("q");

  expect(quits).toBe(1);
});

test("stopping the parts cancels the redraw, once", () => {
  const tui = parts();

  tui.stop();
  tui.stop();

  expect(tui.cancelled()).toBe(1);
});

/** A repository view standing in for the ones still to come: it draws, and the app draws around it. */
const repository = (name: string, body: string): Screen => ({
  breadcrumb: () => [name],
  draw: (frame, rect) => {
    text(frame, rect.x, rect.y, body, frame.styles.style({ bold: true }), rect);
    return null;
  },
  key: () => false,
  hints: () => "1 2 tabs",
  help: () => [["1 2", "PRs / Issues"]],
});

/** A stack over a Home that remembers its focus, and pushes a Repository view on `enter`. */
const stackOf = () => {
  const repo = repository("acme/busy", "the repository's PRs");
  let focus = 0;
  const home: Screen = {
    breadcrumb: () => ["Home"],
    draw: (frame, rect) => {
      text(frame, rect.x, rect.y, `focused Item ${focus}`, frame.styles.style({ bold: true }), rect);
      return null;
    },
    key: (input) => {
      if (input.name === "down" || input.text === "j") {
        focus += 1;
        return true;
      }
      if (input.name === "enter") return { kind: "push", screen: repo };
      return false;
    },
    hints: () => "j k move",
    help: () => [["j k", "move between Items"]],
  };
  let quits = 0;
  const stack = screenStack(home, { quit: () => (quits += 1) });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });
  return { app, stack, quits: () => quits };
};

test("a pushed screen draws with the breadcrumb the stack makes, and Home under it keeps its focus", () => {
  const { app, stack } = stackOf();

  app.press("j");
  app.press("enter");
  app.settle();

  expect(app.screen().join("\n")).toContain("Home › acme/busy");
  expect(app.screen().join("\n")).toContain("the repository's PRs");
  expect(app.screen().join("\n")).not.toContain("focused Item");
  expect(stack.screens()).toHaveLength(2);

  app.press("escape");
  app.settle();

  expect(app.screen().join("\n")).toContain("Home");
  expect(app.screen().join("\n")).toContain("focused Item 1");
  expect(app.screen().join("\n")).not.toContain("the repository's PRs");
  expect(stack.screens()).toHaveLength(1);
});

test("esc on Home has nowhere to go, and leaves the screen as it was", () => {
  const { app, stack } = stackOf();

  app.press("escape");
  app.settle();

  expect(stack.screens()).toHaveLength(1);
  expect(app.screen().join("\n")).toContain("focused Item 0");
});

test("the keys every screen answers work over a pushed screen: help, q back, ctrl-c quit", () => {
  const { app, quits } = stackOf();
  app.press("enter");
  app.settle();

  app.press("?");
  app.settle();
  // The pushed screen's own keys, and the ones the app answers for every screen.
  expect(app.screen().join("\n")).toContain("PRs / Issues");
  expect(app.screen().join("\n")).toContain("close these keys");
  app.press("escape");
  app.settle();
  expect(app.screen().join("\n")).not.toContain("PRs / Issues");

  // `q` goes back rather than ending the app, as it does on Home.
  app.press("q");
  app.settle();
  expect(app.screen().join("\n")).toContain("focused Item 0");
  expect(quits()).toBe(0);

  app.press("ctrl+c");
  expect(quits()).toBe(1);
});

test("a pasted q is text, not keys: the app does not quit on one", () => {
  const { app, quits } = stackOf();

  // Two characters arrive in one read, so neither is a keystroke of its own.
  app.input("qq");
  app.settle();

  expect(quits()).toBe(0);
  expect(app.screen().join("\n")).toContain("focused Item 0");
});
