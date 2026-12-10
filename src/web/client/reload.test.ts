import { expect, test } from "bun:test";

import { watchBoot } from "./reload.ts";

/**
 * Runs the poll against scripted answers and scripted visibility, so no test waits or reaches a
 * server: `hidden` is the tab's state on each turn of the loop, and stays visible once it runs out.
 */
const polled = async (ids: Array<string | null>, hidden: boolean[] = []) => {
  let index = 0;
  let reads = 0;
  let waits = 0;
  let reloads = 0;
  await watchBoot({
    read: async () => {
      if (index >= ids.length) throw new Error("the poll read past its scripted answers");
      reads++;
      return ids[index++]!;
    },
    reload: () => reloads++,
    hidden: () => hidden.shift() ?? false,
    wait: async () => {
      waits++;
    },
  });
  return { reads, waits, reloads };
};

test("a tab reloads once when the server answers with an id it did not start with", async () => {
  const { reads, waits, reloads } = await polled(["one", "one", "two"]);

  expect(reads).toBe(3);
  expect(waits).toBe(2);
  expect(reloads).toBe(1);
});

test("a tab whose server is down mid-restart keeps polling and reloads when it is back", async () => {
  const { reads, reloads } = await polled(["one", null, "one", "two"]);

  expect(reads).toBe(4);
  expect(reloads).toBe(1);
});

test("a hidden tab reads nothing, and reads its server again once the owner comes back to it", async () => {
  // Visible, then hidden for two turns, then visible: the tab the owner is looking at is the one
  // that asks, and the one they come back to asks at once rather than after a beat.
  const { reads, waits, reloads } = await polled(["one", "one", "two"], [false, true, true, false, false]);

  expect(reads).toBe(3);
  expect(waits).toBe(4);
  expect(reloads).toBe(1);
});

test("a tab hidden from its first turn reads nothing while it is hidden", async () => {
  // Three hidden turns, then two visible ones: had the hidden tab read, it would have spent the
  // answers above and asked for a fourth.
  const { reads, waits, reloads } = await polled(["one", "two"], [true, true, true, false, false]);

  expect(reads).toBe(2);
  expect(waits).toBe(4);
  expect(reloads).toBe(1);
});
