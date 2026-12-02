import { expect, test } from "bun:test";

import { sameOrigin } from "./same-origin.ts";

const HERE = "http://127.0.0.1:4747";
const PATH = "/api/copilot-review/acme/busy/7";

/** A POST as a browser would send it, with only the headers the test names. */
const post = (headers: Record<string, string>, url = `${HERE}${PATH}`): Request =>
  new Request(url, { method: "POST", headers });

test("a POST from the app's own page passes, with or without Sec-Fetch-Site", () => {
  expect(sameOrigin(post({ origin: HERE, "sec-fetch-site": "same-origin" }))).toBe(true);
  expect(sameOrigin(post({ origin: HERE }))).toBe(true);
});

test("a POST from any loopback name passes, whatever its port", () => {
  expect(sameOrigin(post({ origin: "http://localhost:4747" }, "http://localhost:4747/"))).toBe(true);
  expect(sameOrigin(post({ origin: "http://[::1]:4747" }, "http://[::1]:4747/"))).toBe(true);
});

test("a POST with no Origin is refused", () => {
  expect(sameOrigin(post({}))).toBe(false);
  expect(sameOrigin(post({ "sec-fetch-site": "cross-site" }))).toBe(false);
});

test("Origin: null is refused instead of throwing", () => {
  expect(sameOrigin(post({ origin: "null" }))).toBe(false);
});

test("a malformed Origin is refused instead of throwing", () => {
  expect(sameOrigin(post({ origin: "http://" }))).toBe(false);
  expect(sameOrigin(post({ origin: "not a url" }))).toBe(false);
});

test("a POST from another origin is refused", () => {
  expect(sameOrigin(post({ origin: "https://elsewhere.example" }))).toBe(false);
  expect(sameOrigin(post({ origin: "http://127.0.0.1:5000" }))).toBe(false);
});

test("a POST from the same host over another scheme is refused", () => {
  expect(sameOrigin(post({ origin: "https://127.0.0.1:4747" }))).toBe(false);
});

test("a rebinding Host is refused even when Origin matches it", () => {
  expect(sameOrigin(post({ origin: "http://evil.test:4747" }, "http://evil.test:4747/"))).toBe(false);
});

test("a cross-site Sec-Fetch-Site is refused", () => {
  expect(sameOrigin(post({ origin: HERE, "sec-fetch-site": "cross-site" }))).toBe(false);
  expect(sameOrigin(post({ origin: HERE, "sec-fetch-site": "same-site" }))).toBe(false);
});
