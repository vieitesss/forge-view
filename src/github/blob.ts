// One blob's contents: what a file in a commit holds, decoded as UTF-8 text or reported binary by
// git's rules. A blob never changes, so a caller may cache the answer under its sha; this layer
// only reads GitHub and knows no Allowlist policy, as everywhere in this folder.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { defaultTransport, rest, type GhTransport } from "./gh.ts";
import type { FileContents } from "./types.ts";

interface RawBlob {
  size?: number;
  content?: string;
  encoding?: string;
}

/** How many leading bytes git checks for a NUL before it calls a file binary. */
const BINARY_CHECK_BYTES = 8000;

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * One blob's decoded contents, from one request at its blob sha. With `maxSize`, a blob larger
 * than that many bytes answers too-large with its size.
 */
export async function fetchBlob(
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
  maxSize?: number,
): Promise<FileContents> {
  const { owner, name } = requireRepo(repo);
  const raw = await rest<RawBlob>(
    transport,
    `repos/${owner}/${name}/git/blobs/${encodeURIComponent(sha)}`,
    clock,
  );
  if (raw.encoding !== "base64") throw new Error(`git blob ${sha}: GitHub did not inline its content`);
  const bytes = Buffer.from(raw.content ?? "", "base64");
  const size = raw.size ?? bytes.length;
  if (maxSize !== undefined && size > maxSize) return { kind: "too-large", size };
  if (bytes.subarray(0, BINARY_CHECK_BYTES).includes(0)) return { kind: "binary", size };
  try {
    return { kind: "text", text: UTF8.decode(bytes) };
  } catch {
    return { kind: "binary", size };
  }
}
