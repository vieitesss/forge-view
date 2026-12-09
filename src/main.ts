// Forge View's entry point: `bun src/main.ts` serves the app; `bun src/main.ts tui` runs the
// terminal front end on the same store; `track`, `untrack` and `list` manage the Allowlist and
// exit. `--review` (or REVIEW=1) mounts the feedback overlay.
//
// Environment: PORT (default 4747), FORGE_VIEW_DB (store path, default ~/.forge-view/forge-view.db),
// REVIEW, and FEEDBACK_DIR / FEEDBACK_TO for the overlay's send route.

import { allowlistCommand } from "./cli.ts";
import { sdkRunner } from "./agent/index.ts";
import { systemClock } from "./clock.ts";
import { requestCopilotReview, spawnRunner, updatePullRequestBranch, viewer } from "./github/index.ts";
import { implementationFor, rexRunner } from "./implement/index.ts";
import { createPoller } from "./poller/index.ts";
import { claimFrontEnd, frontEndWarning, warnFrontEnds } from "./store/front-end.ts";
import { defaultStorePath, openStore } from "./store/index.ts";
import { runTui } from "./tui/app.ts";
import { buildAssets } from "./web/assets.ts";
import { createHandler } from "./web/server.ts";

const args = process.argv.slice(2);
const storePath = process.env["FORGE_VIEW_DB"] || defaultStorePath();
const store = openStore(storePath, systemClock);

/**
 * The owner's GitHub login, asked for once and shared: the poller marks In-flight PRs with it and
 * the website names them in the sidebar. It gates neither front end — nothing waits on it, and a
 * failed login is asked for again, rather than cached as a failure.
 */
let loginAsked: Promise<string> | null = null;
const loginOnce = (): Promise<string> => {
  const asked = (loginAsked ??= viewer());
  asked.catch(() => {
    if (loginAsked === asked) loginAsked = null;
  });
  return asked;
};

// The terminal front end: the same store and poller as the website, one Home screen, and the
// terminal until the owner quits. Its own module owns the screen; this one owns the process.
if (args[0] === "tui") {
  const claim = claimFrontEnd(storePath, "tui");
  const warning = claim.others[0];
  const poller = createPoller({ store, clock: systemClock, viewer: loginOnce });
  poller.start();
  const code = await runTui({ store, poller, clock: systemClock, warning: warning ? frontEndWarning(warning) : null });
  poller.stop();
  claim.release();
  store.close();
  process.exit(code);
}

let lines: string[] | null;
try {
  lines = await allowlistCommand(store, args);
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

// A second front end on one store is worth a line, never a refusal (ADR 0006): both poll GitHub,
// so the owner should know. The claim is what the other front end reads.
const claim = claimFrontEnd(storePath, "web");
warnFrontEnds(claim);

const assets = await buildAssets(review);
for (const [name, code] of assets) console.log(`bundled ${name} (${(code.length / 1024).toFixed(1)} kB)`);

const poller = createPoller({ store, clock: systemClock, viewer: loginOnce });
// The sidebar's login never holds the port up (D1): a page served before it lands has no user
// line, and the next render after it lands shows one.
let login: string | null = null;
void loginOnce().then(
  (value) => {
    login = value;
  },
  () => {},
);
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
    login: () => login,
    clock: systemClock,
    copilotReview: (repo, number) => requestCopilotReview(spawnRunner, repo, number),
    updateBranch: (repo, number) => updatePullRequestBranch(spawnRunner, repo, number),
    githubRunner: spawnRunner,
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
