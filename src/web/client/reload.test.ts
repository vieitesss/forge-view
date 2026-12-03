import { expect, test } from "bun:test";

import { watchBoot } from "./reload.ts";

/** Runs the poll against scripted answers, so no test waits or reaches a server. */
const polled = async (ids: Array<string | null>) => {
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
