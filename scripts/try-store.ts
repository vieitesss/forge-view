// One-off proof that the store holds real RepoItems and stays small: the seven prototype
// repositories, fetched once through the machine's read-only `gh` login, into a throwaway
// database. Prints what each repository costs as JSON and compressed, then the file size.
// Not used by the app: run it with `bun run try-store`.

import { rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fetchRepo, viewer } from "../src/github/index.ts";
import { openStore } from "../src/store/index.ts";

const REPOS = [
  "firestartr-pro/firestartr",
  "prefapp/features",
  "prefapp/claims",
  "prefapp/daggerverse",
  "prefapp/tfm",
  "prefapp/skills",
  "prefapp/action-docs-publisher",
];

const path = join(tmpdir(), "forge-view-store-try.db");
rmSync(path, { force: true });

const owner = await viewer();
const store = openStore(path);

let jsonBytes = 0;
let compressedBytes = 0;

for (const repo of REPOS) {
  const started = performance.now();
  const items = await fetchRepo(repo, owner);
  const elapsed = Math.round(performance.now() - started);
  store.track(repo);
  await store.putRepo(repo, items);

  const json = JSON.stringify(items);
  const raw = Buffer.byteLength(json);
  const compressed = Bun.zstdCompressSync(json).length;
  jsonBytes += raw;
  compressedBytes += compressed;

  console.log(
    `${repo.padEnd(32)} ${String(elapsed).padStart(5)} ms  ` +
      `prs ${String(items.openPRs.length).padStart(3)} (in-flight ${items.openPRs.filter((pr) => pr.inFlight).length})  ` +
      `issues ${String(items.openIssues.length).padStart(4)}  ` +
      `closedPRs   ${String(items.closedPRsLast30Days.length).padStart(3)}  ` +
      `closed30d ${String(items.closedLast30Days.length).padStart(3)}  ` +
      `json ${raw} B  zstd ${compressed} B`,
  );
}

const tracked = store.trackedRepositories().length;
store.close();

const size = statSync(path).size;
console.log(`\nrepositories: ${tracked}`);
console.log(`value JSON:  ${jsonBytes} B`);
console.log(`value zstd:  ${compressedBytes} B (${Math.round((compressedBytes / jsonBytes) * 100)}% of JSON)`);
console.log(`database:    ${size} B  ${path}`);
