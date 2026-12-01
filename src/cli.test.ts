import { afterEach, expect, test } from "bun:test";

import { allowlistCommand } from "./cli.ts";
import { openStore, type Store } from "./store/index.ts";

let store: Store | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

const open = (): Store => (store = openStore(":memory:"));

test("track adds a repository to the Allowlist and list shows it", () => {
  const s = open();

  expect(allowlistCommand(s, ["track", "Acme/Busy"])).toEqual(["tracking acme/busy"]);
  expect(allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
});

test("track rejects an invalid name and leaves the Allowlist alone", () => {
  const s = open();

  expect(() => allowlistCommand(s, ["track", "not-a-repo"])).toThrow();
  expect(s.trackedRepositories()).toEqual([]);
});

test("untrack removes a repository", () => {
  const s = open();
  s.track("acme/busy");

  expect(allowlistCommand(s, ["untrack", "acme/busy"])).toEqual(["untracked acme/busy"]);
  expect(s.trackedRepositories()).toEqual([]);
});

test("track without a name is a usage error; other words are not Allowlist commands", () => {
  const s = open();

  expect(() => allowlistCommand(s, ["track"])).toThrow(/usage/);
  expect(allowlistCommand(s, ["--review"])).toBeNull();
  expect(allowlistCommand(s, [])).toBeNull();
});
