import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import type { ListedPR } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import { tuiParts, type TuiDeps } from "./app.ts";

const pr = (number: number): ListedPR => ({
  repo: "acme/busy",
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/acme/busy/pull/${number}`,
  updatedAt: new Date().toISOString(),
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
  return { ...built, app, store, tick: () => tick(), cancelled: () => cancelled };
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
