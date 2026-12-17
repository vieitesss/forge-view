import { expect, test } from "bun:test";

import { commitGraphFor, createCommitGraph, type GraphLoader } from "./graph.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const counting = (): { calls: string[]; loader: GraphLoader } => {
  const calls: string[] = [];
  const loader: GraphLoader = {
    mergeBase: async (_path, a, b) => {
      calls.push(`mb ${a} ${b}`);
      return { ok: true, value: null };
    },
    commitCount: async (_path, a, b) => {
      calls.push(`cc ${a} ${b}`);
      return { ok: true, value: 2 };
    },
    refExists: async (_path, oid) => {
      calls.push(`re ${oid}`);
      return { ok: true, value: true };
    },
  };
  return { calls, loader };
};

test("commit-graph answers are memoized by full commit SHA, including a null merge-base", async () => {
  const { calls, loader } = counting();
  const graph = createCommitGraph(loader);

  expect(await graph.mergeBase("/w", A, B)).toEqual({ ok: true, value: null });
  expect(await graph.mergeBase("/w", A, B)).toEqual({ ok: true, value: null });
  expect(await graph.commitCount("/w", A, B)).toEqual({ ok: true, value: 2 });
  expect(await graph.commitCount("/w", A, B)).toEqual({ ok: true, value: 2 });
  expect(await graph.refExists("/w", C)).toEqual({ ok: true, value: true });
  expect(await graph.refExists("/w", C)).toEqual({ ok: true, value: true });

  expect(calls).toEqual([`mb ${A} ${B}`, `cc ${A} ${B}`, `re ${C}`]);
});

test("a moving ref name or short sha is asked every time", async () => {
  const { calls, loader } = counting();
  const graph = createCommitGraph(loader);

  await graph.commitCount("/w", "origin/main", "HEAD");
  await graph.commitCount("/w", "origin/main", "HEAD");
  await graph.refExists("/w", "HEAD");
  await graph.refExists("/w", C.slice(0, 7));

  expect(calls).toEqual([
    "cc origin/main HEAD",
    "cc origin/main HEAD",
    "re HEAD",
    `re ${C.slice(0, 7)}`,
  ]);
});

test("a clone keeps one commit graph across polls and another clone gets its own", () => {
  const path = `/forge-view-test/${process.pid}/clone-a`;
  expect(commitGraphFor(path)).toBe(commitGraphFor(path));
  expect(commitGraphFor(path)).not.toBe(commitGraphFor(`${path}-b`));
});

test("a failed answer is not cached, and a full cache drops its oldest answer", async () => {
  const calls: string[] = [];
  let fail = true;
  const loader: GraphLoader = {
    mergeBase: async () => ({ ok: true, value: null }),
    commitCount: async () => {
      calls.push("cc");
      return fail ? { ok: false, error: { kind: "git-failed", message: "boom" } } : { ok: true, value: 1 };
    },
    refExists: async (_path, oid) => ({ ok: true, value: oid === C }),
  };
  const graph = createCommitGraph(loader, 2);

  expect((await graph.commitCount("/w", A, B)).ok).toBe(false);
  fail = false;
  expect(await graph.commitCount("/w", A, B)).toEqual({ ok: true, value: 1 });
  expect(calls).toEqual(["cc", "cc"]);

  await graph.refExists("/w", C);
  await graph.commitCount("/w", A, C);
  expect(await graph.commitCount("/w", A, B)).toEqual({ ok: true, value: 1 });
  expect(calls).toEqual(["cc", "cc", "cc", "cc"]);
});

test("a missing commit is asked again, so a later fetch is seen", async () => {
  let fetched = false;
  const calls: string[] = [];
  const graph = createCommitGraph({
    mergeBase: async () => ({ ok: true, value: null }),
    commitCount: async () => ({ ok: true, value: 0 }),
    refExists: async () => {
      calls.push("re");
      return { ok: true, value: fetched };
    },
  });

  expect(await graph.refExists("/w", A)).toEqual({ ok: true, value: false });
  fetched = true;
  expect(await graph.refExists("/w", A)).toEqual({ ok: true, value: true });
  expect(await graph.refExists("/w", A)).toEqual({ ok: true, value: true });
  expect(calls).toEqual(["re", "re"]);
});
