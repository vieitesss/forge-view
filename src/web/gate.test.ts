import { expect, test } from "bun:test";

import { trackedItem, writeItem, writeRepo, writeRequest, type Refusal } from "./gate.ts";

const HERE = "http://127.0.0.1:4747";
/** A write's path, as the router splits one: the owner, the name, and the Item number. */
const PATH = { owner: "acme", name: "busy", number: "7" };

/** The Allowlist, as the gate reads one. */
const allowlist = (tracked: string[]) => ({ trackedRepositories: () => tracked });
const TRACKED = allowlist(["acme/busy"]);

/** A write as a browser sends it: the route's method, from the app's own page. */
const write = (method = "POST", headers: Record<string, string> = { origin: HERE }): Request =>
  new Request(`${HERE}/api/copilot-review/acme/busy/7`, { method, headers });

/** The refusal a gate answered with, as the wire carries it: a pass fails here. */
const refusal = async (gate: { ok: true } | Refusal): Promise<{ status: number; body: string; allow: string | null }> => {
  if (gate.ok) throw new Error("the gate accepted the request");
  return { status: gate.response.status, body: await gate.response.text(), allow: gate.response.headers.get("allow") };
};

test("a request of the route's method, from this origin, passes", () => {
  expect(writeRequest(write(), ["POST"])).toEqual({ ok: true });
});

test("a method the write does not take is a 405 that says which ones it does", async () => {
  expect(await refusal(writeRequest(write("GET"), ["POST"]))).toEqual({
    status: 405,
    body: "method not allowed",
    allow: "POST",
  });
  expect(await refusal(writeRequest(write("PUT"), ["POST", "DELETE"]))).toEqual({
    status: 405,
    body: "method not allowed",
    allow: "POST, DELETE",
  });
});

test("a write from another page is a 403 that says forbidden", async () => {
  const elsewhere = write("POST", { origin: "https://elsewhere.example" });
  expect(await refusal(writeRequest(elsewhere, ["POST"]))).toEqual({ status: 403, body: "forbidden", allow: null });
});

test("a write with no Origin at all is a 403", async () => {
  expect(await refusal(writeRequest(write("POST", {}), ["POST"]))).toEqual({ status: 403, body: "forbidden", allow: null });
});

test("the method is refused before the origin, so a read of a write's path is a 405", async () => {
  const elsewhere = write("GET", { origin: "https://elsewhere.example" });
  expect((await refusal(writeRequest(elsewhere, ["POST"]))).status).toBe(405);
});

test("a write on a Tracked Repository's Item passes and names the Item", () => {
  expect(writeItem(TRACKED, write(), PATH, ["POST"])).toEqual({ ok: true, repo: "acme/busy", number: 7 });
});

test("a write on an Item no Tracked Repository holds is a 404", async () => {
  const gate = writeItem(TRACKED, write(), { owner: "other", name: "thing", number: "7" }, ["POST"]);
  expect(await refusal(gate)).toEqual({ status: 404, body: "not found", allow: null });
});

test("a path that names no Item is a 404", async () => {
  const seven = writeItem(TRACKED, write(), { ...PATH, number: "seven" }, ["POST"]);
  const zero = writeItem(TRACKED, write(), { ...PATH, number: "0" }, ["POST"]);
  expect([await refusal(seven), await refusal(zero)].map(({ status, body }) => [status, body])).toEqual([
    [404, "not found"],
    [404, "not found"],
  ]);
});

test("the origin is refused before the Allowlist, so a page that is not this app learns nothing", async () => {
  const elsewhere = write("POST", { origin: "https://elsewhere.example" });
  const gate = writeItem(TRACKED, elsewhere, { owner: "other", name: "thing", number: "7" }, ["POST"]);
  expect((await refusal(gate)).status).toBe(403);
});

test("a write whose own answer is the Allowlist's leaves the test out, and takes an untracked Item", () => {
  expect(writeItem(TRACKED, write(), { owner: "other", name: "thing", number: "7" }, ["POST"], false)).toEqual({
    ok: true,
    repo: "other/thing",
    number: 7,
  });
});

test("a write on a repository in the Allowlist passes with the name it parsed", () => {
  const gate = writeRepo(TRACKED, write(), { owner: "Acme", name: "Busy" }, ["POST"]);
  expect(gate.ok && gate.repo).toEqual({ id: "acme/busy", display: "Acme/Busy", owner: "Acme", name: "Busy" });
});

test("a write on a repository outside the Allowlist, or a name that is not one, is a 404", async () => {
  const untracked = writeRepo(TRACKED, write(), { owner: "other", name: "thing" }, ["POST"]);
  const malformed = writeRepo(TRACKED, write(), { owner: "acme", name: "bad name" }, ["POST"]);
  expect([await refusal(untracked), await refusal(malformed)].map(({ status, body }) => [status, body])).toEqual([
    [404, "not found"],
    [404, "not found"],
  ]);
});

test("Track's repository need not be on the Allowlist yet", () => {
  const gate = writeRepo(TRACKED, write(), { owner: "acme", name: "new" }, ["POST"], false);
  expect(gate.ok && gate.repo.display).toBe("acme/new");
});

test("the Item a read's path names is the gate's, with no request to check", async () => {
  expect(trackedItem(TRACKED, PATH)).toEqual({ ok: true, repo: "acme/busy", number: 7 });
  expect(await refusal(trackedItem(TRACKED, { owner: "other", name: "thing", number: "7" }))).toEqual({
    status: 404,
    body: "not found",
    allow: null,
  });
});
