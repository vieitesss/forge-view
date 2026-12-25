import { expect, test } from "bun:test";
import { fetchBlob } from "./blob.ts";
import { type GhRequest, type GhResponse, type GhTransport, RateLimited } from "./gh.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const blob = (bytes: Buffer): GhResponse =>
  answer({ size: bytes.length, content: bytes.toString("base64"), encoding: "base64" });

test("a blob decodes as UTF-8 text, non-ASCII included, from one request", async () => {
  const requests: GhRequest[] = [];
  const text = "Café — 你好\n";
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return blob(Buffer.from(text, "utf8"));
  };

  expect(await fetchBlob("acme/widgets", SHA, transport)).toEqual({ kind: "text", text });
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    `GET repos/acme/widgets/git/blobs/${SHA}`,
  ]);
});

test("an empty blob is empty text", async () => {
  const transport: GhTransport = async () => blob(Buffer.alloc(0));

  expect(await fetchBlob("acme/widgets", SHA, transport)).toEqual({ kind: "text", text: "" });
});

test("a NUL byte in the first 8,000 bytes is binary, and one after them is text", async () => {
  let bytes = Buffer.alloc(8000, 0x61);
  bytes[7999] = 0;
  const transport: GhTransport = async () => blob(bytes);

  expect(await fetchBlob("acme/widgets", SHA, transport)).toEqual({ kind: "binary", size: 8000 });

  bytes = Buffer.alloc(8001, 0x61);
  bytes[8000] = 0;
  expect(await fetchBlob("acme/widgets", SHA, transport)).toEqual({
    kind: "text",
    text: `${"a".repeat(8000)}\0`,
  });
});

test("bytes that are not valid UTF-8 are binary with the blob's size", async () => {
  const transport: GhTransport = async () => blob(Buffer.from([0xff, 0xfe, 0x61]));

  expect(await fetchBlob("acme/widgets", SHA, transport)).toEqual({ kind: "binary", size: 3 });
});

test("any blob failure throws", async () => {
  const transport: GhTransport = async () => answer({ message: "Server Error" }, 500);

  await expect(fetchBlob("acme/widgets", SHA, transport)).rejects.toThrow("blobs");
});

test("a rate-limited blob read throws RateLimited unchanged", async () => {
  const transport: GhTransport = async () =>
    answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(fetchBlob("acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
});
