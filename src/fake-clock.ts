// A Clock the test moves by hand. Shared by the store, GitHub and poller tests.

import type { Clock } from "./clock.ts";

export const EPOCH = Date.UTC(2026, 11, 1);

export interface FakeClock extends Clock {
  advance(byMs: number): void;
}

export const fakeClock = (start: number = EPOCH): FakeClock => {
  let ms = start;
  return Object.assign(() => ms, {
    advance: (by: number): void => {
      ms += by;
    },
  });
};
