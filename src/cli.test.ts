import { afterEach, expect, test } from "bun:test";

import { allowlistCommand } from "./cli.ts";
import type { GhResponse, GhRunner } from "./github/index.ts";
import { openStore, type Store } from "./store/index.ts";

let store: Store | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

const open = (): Store => (store = openStore(":memory:"));

/** A gh that answers every Track check with `response` and counts how often it was asked. */
const github = (response: Partial<GhResponse> = {}): { runner: GhRunner; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    runner: async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ full_name: "Acme/Busy" }), stderr: "", headers: {}, ...response };
    },
  };
};

test("track adds a repository to the Allowlist, answers GitHub's spelling of it, and list shows it", async () => {
  const s = open();
  const { runner } = github();

  expect(await allowlistCommand(s, ["track", "acme/busy"], runner)).toEqual(["Acme/Busy"]);
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
});

test("track of a repository GitHub does not know says so, and leaves the Allowlist alone", async () => {
  const s = open();
  const { runner } = github({ status: 404, body: JSON.stringify({ message: "Not Found" }) });

  await expect(allowlistCommand(s, ["track", "acme/buz"], runner)).rejects.toThrow("acme/buz not found, or you have no access");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track that cannot reach GitHub says so instead of guessing a name", async () => {
  const s = open();
  const { runner } = github({ status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) });

  await expect(allowlistCommand(s, ["track", "acme/busy"], runner)).rejects.toThrow("Couldn't reach GitHub, try again");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track of a repository already on the Allowlist answers it without asking GitHub again", async () => {
  const s = open();
  s.track("acme/busy");
  const { runner, calls } = github();

  expect(await allowlistCommand(s, ["track", "ACME/Busy"], runner)).toEqual(["acme/busy"]);
  expect(calls()).toBe(0);
});

test("track rejects an invalid name and leaves the Allowlist alone", async () => {
  const s = open();
  const { runner, calls } = github();

  await expect(allowlistCommand(s, ["track", "not-a-repo"], runner)).rejects.toThrow(/not an owner\/name pair/);
  expect(calls()).toBe(0);
  expect(s.trackedRepositories()).toEqual([]);
});

test("untrack removes a repository", async () => {
  const s = open();
  s.track("acme/busy");

  expect(await allowlistCommand(s, ["untrack", "acme/busy"])).toEqual(["untracked acme/busy"]);
  expect(s.trackedRepositories()).toEqual([]);
});

test("track without a name is a usage error; other words are not Allowlist commands", async () => {
  const s = open();

  await expect(allowlistCommand(s, ["track"])).rejects.toThrow(/usage/);
  expect(await allowlistCommand(s, ["--review"])).toBeNull();
  expect(await allowlistCommand(s, [])).toBeNull();
});
