import { expect, test } from "bun:test";

import { fakeClock } from "./fake-clock.ts";
import { listing, pr } from "./fixtures.ts";
import { searchIndex } from "./search-index.ts";
import { openStore } from "./store/index.ts";

const flags = {
  reviewDecision: "APPROVED" as const,
  checks: "FAILURE" as const,
  copilot: { verdict: "yellow" as const, pending: false },
};

test("an open PR's cached review, checks and Copilot flags carry into its Search row, and a closed PR's do not", async () => {
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  await store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Open flagged", ...flags })], {
      closedPRsLast30Days: [pr("acme/busy", 8, { title: "Closed flagged", state: "CLOSED", ...flags })],
    }),
  );

  const index = searchIndex(store);
  const open = index.items.find((item) => item.number === 7);
  const closed = index.items.find((item) => item.number === 8);

  expect(open?.flags).toEqual(flags);
  expect(closed).toBeDefined();
  expect(closed?.flags).toBeUndefined();
});
