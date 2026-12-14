#!/usr/bin/env bun
// Forge View's entry point: `bun src/main.ts` runs the terminal front end; `track` and `untrack` and
// `list` manage the Allowlist, `pin` and `unpin` keep Pinned Issues, `home` prints Home from the
// cache, `notes` prints a pull request's open Notes and `note reply` / `note resolve` answer one, and
// all of them exit; `help` prints the usage and `skill` the bundled skill.
//
// Environment: FORGE_VIEW_DB (store path, default ~/.forge-view/forge-view.db) and FORGE_VIEW_DEBUG
// (`1` turns Debug mode on: `ctrl-]` writes the owner's remarks to a `debug` folder beside the store
// — see GLOSSARY.md).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isStoreInvocation, parseInvocation, SKILL, storeCommand, USAGE } from "./cli.ts";
import { systemClock } from "./clock.ts";
import { prefetchGithubToken } from "./github/index.ts";
import { createLogin } from "./login.ts";
import { createPoller } from "./poller/index.ts";
import { claimFrontEnd, defaultStorePath, frontEndWarning, openStore } from "./store/index.ts";
import { runTui } from "./tui/app.ts";
import type { DebugSink } from "./tui/debug.ts";

const args = process.argv.slice(2);
// The command line is read before anything opens: usage and a bad word answer at once, without a
// store.
const invocation = parseInvocation(args);
if (invocation.kind === "usage") {
  console.log(USAGE);
  process.exit(0);
}
if (invocation.kind === "skill") {
  console.log(SKILL);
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
 * The sink Debug mode writes through: one JSON file per Debug comment, in a `debug` folder beside the
 * store, made the first time the owner saves one — a run that never writes a comment leaves no folder
 * behind. A run whose `FORGE_VIEW_DEBUG` is not `1` has no sink at all, and shows and does nothing
 * of it.
 */
const debug: DebugSink | undefined = process.env["FORGE_VIEW_DEBUG"] === "1"
  ? (fileName, text) => {
      const folder = join(dirname(storePath), "debug");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, fileName), text);
    }
  : undefined;

// The store commands manage the store and exit; the terminal front end is the rest.
if (isStoreInvocation(invocation)) {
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

/** The owner's GitHub login: the poller marks In-flight PRs with it. It gates nothing, and a failed
 * login is asked for again rather than cached as a failure. */
const login = createLogin();

// The terminal front end: one Home screen, and the terminal until the owner quits. Its own module
// owns the screen; this one owns the process.
//
// The token direct requests need is asked for here, while the first frame is drawn from the cache:
// no paint waits on `gh`, and the first request finds the lookup already in flight.
prefetchGithubToken();
const claim = claimFrontEnd(storePath);
const warning = claim.others[0];
const poller = createPoller({ store, clock: systemClock, viewer: login.ask });
// `runTui` starts it once the first frame is drawn, so the owner's first paint waits on no `gh`.
const code = await runTui({ store, poller, clock: systemClock, warning: warning ? frontEndWarning(warning) : null, debug });
poller.stop();
claim.release();
store.close();
process.exit(code);
