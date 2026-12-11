#!/usr/bin/env bun
// Forge View's entry point: `bun src/main.ts` serves the app; `bun src/main.ts tui` runs the
// terminal front end on the same store; `track` and `untrack` and `list` manage the Allowlist,
// `pin` and `unpin` keep Pinned Issues, `home` prints Home from the cache, and all of them exit;
// `help` prints the usage. `--review` (or REVIEW=1) mounts the feedback overlay.
//
// Environment: PORT (default 4747), FORGE_VIEW_DB (store path, default ~/.forge-view/forge-view.db),
// REVIEW, and FEEDBACK_DIR / FEEDBACK_TO for the overlay's send route.

import { parseInvocation, storeCommand, USAGE } from "./cli.ts";
import { sdkRunner } from "./agent/index.ts";
import { systemClock } from "./clock.ts";
import { requestCopilotReview, spawnRunner, updatePullRequestBranch } from "./github/index.ts";
import { implementationFor, rexRunner } from "./implement/index.ts";
import { createLogin } from "./login.ts";
import { createPoller } from "./poller/index.ts";
import { claimFrontEnd, frontEndWarning, warnFrontEnds } from "./store/front-end.ts";
import { defaultStorePath, openStore } from "./store/index.ts";
import { runTui } from "./tui/app.ts";
import { buildAssets } from "./web/assets.ts";
import { createHandler } from "./web/server.ts";

const args = process.argv.slice(2);
// The command line is read before anything opens: usage and a bad word answer at once, on any
// port, without a store.
const invocation = parseInvocation(args);
if (invocation.kind === "usage") {
  console.log(USAGE);
  process.exit(0);
}
if (invocation.kind === "unknown") {
  console.error(`unknown command: ${invocation.command}`);
  console.error(USAGE);
  process.exit(2);
}

const storePath = process.env["FORGE_VIEW_DB"] || defaultStorePath();
const store = openStore(storePath, systemClock);

/**
 * The owner's GitHub login, shared by both front ends: the poller marks In-flight PRs with it and
 * the website names them in the sidebar. It gates neither front end, and a failed login is asked
 * for again rather than cached as a failure.
 */
const login = createLogin();

// The terminal front end: the same store and poller as the website, one Home screen, and the
// terminal until the owner quits. Its own module owns the screen; this one owns the process.
if (invocation.kind === "tui") {
  const claim = claimFrontEnd(storePath, "tui");
  const warning = claim.others[0];
  const poller = createPoller({ store, clock: systemClock, viewer: login.ask });
  // `runTui` starts it once the first frame is drawn, so the owner's first paint waits on no `gh`.
  const code = await runTui({ store, poller, clock: systemClock, warning: warning ? frontEndWarning(warning) : null });
  poller.stop();
  claim.release();
  store.close();
  process.exit(code);
}

// The store commands manage the store and exit; `serve` is the rest.
if (invocation.kind === "allowlist" || invocation.kind === "pins" || invocation.kind === "home") {
  let lines: string[];
  try {
    lines = await storeCommand(store, invocation);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    store.close();
    process.exit(1);
  }
  for (const line of lines) console.log(line);
  store.close();
  process.exit(0);
}

const review = invocation.review || process.env["REVIEW"] === "1";
const port = Number(process.env["PORT"] || 4747);

// A second front end on one store is worth a line, never a refusal (ADR 0006): both poll GitHub,
// so the owner should know. The claim is what the other front end reads.
const claim = claimFrontEnd(storePath, "web");
warnFrontEnds(claim);

/** Bun's failed bind for a port someone else answers on. */
const isPortInUse = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "EADDRINUSE";

const assets = await buildAssets(review);
for (const [name, code] of assets) console.log(`bundled ${name} (${(code.length / 1024).toFixed(1)} kB)`);

const poller = createPoller({ store, clock: systemClock, viewer: login.ask });
// The sidebar's login never holds the port up (D1): a page served before it lands has no user
// line, and the next render after it lands shows one.
void login.ask();
// A port another Forge View (or anything else) already holds is one line, not a stack trace.
let server: ReturnType<typeof Bun.serve>;
try {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    // Home holds the response open while the poller fetches an uncached repository.
    idleTimeout: 120,
    fetch: createHandler({
      store,
      poller,
      assets,
      review,
      login: login.current,
      clock: systemClock,
      copilotReview: (repo, number) => requestCopilotReview(spawnRunner, repo, number),
      updateBranch: (repo, number) => updatePullRequestBranch(spawnRunner, repo, number),
      githubRunner: spawnRunner,
      agentRunner: sdkRunner,
      implementation: (repo) => implementationFor(repo),
      rexRunner,
    }),
  });
} catch (error) {
  if (!isPortInUse(error)) throw error;
  console.error(`port ${port} is in use (another Forge View?); set PORT to use another`);
  poller.stop();
  claim.release();
  store.close();
  process.exit(1);
}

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
