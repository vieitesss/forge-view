import { expect, test } from "bun:test";

import { settle } from "../settle.ts";
import { mapPool } from "./pool.ts";

const deferred = (): { promise: Promise<number>; resolve: (value: number) => void } => {
  let resolve!: (value: number) => void;
  const promise = new Promise<number>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("mapPool runs at most limit tasks at once and returns results in input order", async () => {
  const gates = Array.from({ length: 5 }, deferred);
  const started: number[] = [];
  let running = 0;
  let peak = 0;
  const results = mapPool(
    [0, 1, 2, 3, 4],
    async (index) => {
      started.push(index);
      running += 1;
      peak = Math.max(peak, running);
      const value = await gates[index]!.promise;
      running -= 1;
      return value;
    },
    2,
  );

  expect(started).toEqual([0, 1]);
  gates[1]!.resolve(10);
  await settle();
  expect(started).toEqual([0, 1, 2]);
  gates[0]!.resolve(0);
  await settle();
  expect(started).toEqual([0, 1, 2, 3]);
  gates[3]!.resolve(30);
  gates[2]!.resolve(20);
  await settle();
  gates[4]!.resolve(40);

  expect(await results).toEqual([0, 10, 20, 30, 40]);
  expect(peak).toBe(2);
});
