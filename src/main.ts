// Forge View's entry point: `bun src/main.ts` serves the app; `track`, `untrack` and `list`
// manage the Allowlist and exit. `--review` (or REVIEW=1) mounts the feedback overlay.
//
// Serving claims `<store path>.pid` for as long as it runs, and warns on stderr naming the other
// live Forge View front ends on the same store; it never refuses to start.
//
// Environment: PORT (default 4747), FORGE_VIEW_DB (store path, default ~/.forge-view/forge-view.db),
// REVIEW, and FEEDBACK_DIR / FEEDBACK_TO for the overlay's send route.

import { allowlistCommand } from "./cli.ts";
import { sdkRunner } from "./agent/index.ts";
import { systemClock } from "./clock.ts";
import { requestCopilotReview, spawnRunner, updatePullRequestBranch, viewer } from "./github/index.ts";
import { implementationFor, rexRunner } from "./implement/index.ts";
import { createPoller } from "./poller/index.ts";
import { defaultStorePath, openStore } from "./store/index.ts";
import { claimFrontEnd } from "./store/front-end.ts";
import { buildAssets } from "./web/assets.ts";
import { createHandler } from "./web/server.ts";

const args = process.argv.slice(2);
const storePath = process.env["FORGE_VIEW_DB"] || defaultStorePath();
const store = openStore(storePath, systemClock);

let lines: string[] | null;
try {
  lines = allowlistCommand(store, args);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  store.close();
  process.exit(1);
}
if (lines) {
  for (const line of lines) console.log(line);
  store.close();
  process.exit(0);
}

const review = args.includes("--review") || process.env["REVIEW"] === "1";
const port = Number(process.env["PORT"] || 4747);

// Serving makes this process a Front end on the store, so it claims a pid in the pid file beside the
// database and names every other live front end already there. It warns; it never refuses.
const claim = claimFrontEnd(storePath);
if (claim.otherPids.length > 0) {
  console.error(`another Forge View front end (pid ${claim.otherPids.join(", ")}) is already using ${storePath}`);
}

const assets = await buildAssets(review);
for (const [name, code] of assets) console.log(`bundled ${name} (${(code.length / 1024).toFixed(1)} kB)`);

const poller = createPoller({ store, clock: systemClock });
const login = await viewer().catch(() => null);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  // Home holds the response open while the poller fetches an uncached repository.
  idleTimeout: 120,
  fetch: createHandler({
    store,
    poller,
    assets,
    review,
    login,
    clock: systemClock,
    copilotReview: (repo, number) => requestCopilotReview(spawnRunner, repo, number),
    updateBranch: (repo, number) => updatePullRequestBranch(spawnRunner, repo, number),
    agentRunner: sdkRunner,
    implementation: (repo) => implementationFor(repo),
    rexRunner,
  }),
});

poller.start();
console.log(`Forge View on http://127.0.0.1:${server.port}${review ? " (review mode)" : ""}`);
if (!store.trackedRepositories().length) {
  console.log("No Tracked Repositories yet. Add one: bun src/main.ts track owner/name");
}

const shutdown = (): void => {
  poller.stop();
  void server.stop();
  claim.release();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
