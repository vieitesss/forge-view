import { expect, test } from "bun:test";

import { trackedItem, writeGate, type Refusal } from "./gate.ts";

const HERE = "http://127.0.0.1:4747";
/** A write's path, as the router splits one: the owner, the name, and the Item number. */
const PATH = { owner: "acme", name: "busy", number: "7" };

/** The Allowlist, as the gate reads one. */
const allowlist = (tracked: string[]) => ({ trackedRepositories: () => tracked });
const TRACKED = allowlist(["acme/busy"]);

/** A request as a browser sends it: the route's method, from the app's own page. */
const write = (method = "POST", headers: Record<string, string> = { origin: HERE }): Request =>
  new Request(`${HERE}/api/copilot-review/acme/busy/7`, { method, headers });

/** The refusal a gate answered with, as the wire carries it: a pass fails here. */
const refusal = async (gate: { ok: true } | Refusal): Promise<{ status: number; body: string; allow: string | null }> => {
  if (gate.ok) throw new Error("the gate accepted the request");
  return { status: gate.response.status, body: await gate.response.text(), allow: gate.response.headers.get("allow") };
};

test("a write from this origin on a Tracked Repository's Item passes and names the Item", () => {
  expect(writeGate(TRACKED, write(), PATH, { methods: ["POST"] })).toEqual({ ok: true, repo: "acme/busy", number: 7 });
});

test("a write whose path names a repository passes with the name it parsed", () => {
  const gate = writeGate(TRACKED, write(), { owner: "Acme", name: "Busy" }, { methods: ["POST"] });
  expect(gate.ok && gate.repo).toEqual({ id: "acme/busy", display: "Acme/Busy", owner: "Acme", name: "Busy" });
});

test("a write whose path names nothing passes, and has nothing to hand back", () => {
  expect(writeGate(TRACKED, write(), null, { methods: ["POST"] })).toEqual({ ok: true });
});

test("a method the write does not take is a 405 that says which ones it does", async () => {
  expect(await refusal(writeGate(TRACKED, write("GET"), PATH, { methods: ["POST"] }))).toEqual({
    status: 405,
    body: "method not allowed",
    allow: "POST",
  });
  expect(await refusal(writeGate(TRACKED, write("PUT"), PATH, { methods: ["POST", "DELETE"] }))).toEqual({
    status: 405,
    body: "method not allowed",
    allow: "POST, DELETE",
  });
});

test("a write from another page is a 403 that says forbidden", async () => {
  const elsewhere = write("POST", { origin: "https://elsewhere.example" });
  expect(await refusal(writeGate(TRACKED, elsewhere, PATH, { methods: ["POST"] }))).toEqual({
    status: 403,
    body: "forbidden",
    allow: null,
  });
});

test("a write with no Origin at all is a 403", async () => {
  expect(await refusal(writeGate(TRACKED, write("POST", {}), PATH, { methods: ["POST"] }))).toEqual({
    status: 403,
    body: "forbidden",
    allow: null,
  });
});

test("the method is refused before the origin, so a read of a write's path is a 405", async () => {
  const elsewhere = write("GET", { origin: "https://elsewhere.example" });
  expect((await refusal(writeGate(TRACKED, elsewhere, PATH, { methods: ["POST"] }))).status).toBe(405);
});

test("an Item no Tracked Repository holds is a 404", async () => {
  const gate = writeGate(TRACKED, write(), { owner: "other", name: "thing", number: "7" }, { methods: ["POST"] });
  expect(await refusal(gate)).toEqual({ status: 404, body: "not found", allow: null });
});

test("a path that names no Item, or no repository, is a 404", async () => {
  const item = writeGate(TRACKED, write(), { ...PATH, number: "seven" }, { methods: ["POST"] });
  const zero = writeGate(TRACKED, write(), { ...PATH, number: "0" }, { methods: ["POST"] });
  const repo = writeGate(TRACKED, write(), { owner: "acme", name: "bad name" }, { methods: ["POST"] });
  expect([await refusal(item), await refusal(zero), await refusal(repo)].map(({ status, body }) => [status, body])).toEqual([
    [404, "not found"],
    [404, "not found"],
    [404, "not found"],
  ]);
});

test("the origin is refused before the Allowlist, so a page that is not this app learns nothing", async () => {
  const elsewhere = write("POST", { origin: "https://elsewhere.example" });
  const gate = writeGate(TRACKED, elsewhere, { owner: "other", name: "thing", number: "7" }, { methods: ["POST"] });
  expect((await refusal(gate)).status).toBe(403);
});

test("a route whose own answer is the Allowlist's leaves the test out, and takes an untracked Item", () => {
  const gate = writeGate(TRACKED, write(), { owner: "other", name: "thing", number: "7" }, { methods: ["POST"], allowlist: false });
  expect(gate).toEqual({ ok: true, repo: "other/thing", number: 7 });
});

test("Track's repository need not be on the Allowlist yet", () => {
  const gate = writeGate(TRACKED, write(), { owner: "acme", name: "new" }, { methods: ["POST"], allowlist: false });
  expect(gate.ok && gate.repo.display).toBe("acme/new");
});

test("the Item a read's path names is the gate's without the write's rules", async () => {
  expect(trackedItem(TRACKED, PATH)).toEqual({ ok: true, repo: "acme/busy", number: 7 });
  expect(await refusal(trackedItem(TRACKED, { owner: "other", name: "thing", number: "7" }))).toEqual({
    status: 404,
    body: "not found",
    allow: null,
  });
});
