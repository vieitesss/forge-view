// The Agent SDK is loaded by the first run that needs it, and by nothing a launch does: parsing it
// costs ~1.5 s, and both front ends draw Home before anyone runs an Agent Session (first-seconds lag
// research, S2). Each test below drives a process of its own, because the two things worth saying
// about a borrowed load — "nobody loaded it" and "loading it failed" — are stated by the module
// registry for the whole process: a test file that mocks the SDK leaves an entry for it here, and a
// mock registered for a second time reloads it with the second factory, which is a rejection the
// first test could not survive. A fresh process is where the registry says what actually happened.

import { expect, test } from "bun:test";

/** The modules a launch parses before either front end can draw: the entry point's own imports. */
const LAUNCH = ["./src/agent/index.ts", "./src/web/server.ts", "./src/tui/app.ts"];

/** What "no module a launch imports loads the SDK" asks: the SDK modules the registry holds. */
const LOADED = `
const sdk = () => Object.keys(require.cache).filter((file) => file.includes("@anthropic-ai/claude-agent-sdk"));
const loaded = {};
for (const path of ${JSON.stringify(LAUNCH)}) {
  await import(path);
  loaded[path] = sdk();
}
console.log(JSON.stringify(loaded));
`;

/**
 * An SDK that cannot be loaded at all, as a broken install leaves it: a factory that throws rejects
 * the import that asks for it. The one-run Agent Session records that as its error and ends failed.
 */
const FAILED_LOAD = `
import { mock } from "bun:test";

const MESSAGE = "the Agent SDK could not be loaded";
mock.module("@anthropic-ai/claude-agent-sdk", () => {
  throw new Error(MESSAGE);
});

const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(String(reason)));

const { openStore } = await import("./src/store/index.ts");
const { sdkRunner } = await import("./src/agent/runner.ts");
const { createAgentSessions } = await import("./src/agent/sessions.ts");

const store = openStore(":memory:", Date.now);
store.track("acme/widgets");
const sessions = createAgentSessions({ runner: sdkRunner, clock: Date.now, store });
const started = sessions.start({ repo: "acme/widgets", number: 42, kind: "pr-body", prompt: "Update PR 42" }).state;

let ended = sessions.get("acme/widgets", 42, "pr-body");
for (let wait = 0; wait < 200 && ended !== null && ended.state === "running"; wait += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  ended = sessions.get("acme/widgets", 42, "pr-body");
}
store.close();
console.log(JSON.stringify({ started, state: ended?.state ?? null, error: ended?.error ?? null, unhandled }));
`;

/** Runs a script in a bun process of its own, from the repository root, and answers with its JSON. */
const probe = (script: string): unknown => {
  const run = Bun.spawnSync({
    cmd: [process.execPath, "-e", script],
    cwd: `${import.meta.dir}/../..`,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.stderr.toString()).toBe("");
  return JSON.parse(run.stdout.toString());
};

test("no module a launch imports loads the Agent SDK", () => {
  expect(probe(LOADED)).toEqual({
    "./src/agent/index.ts": [],
    "./src/web/server.ts": [],
    "./src/tui/app.ts": [],
  });
});

test("an SDK that fails to load fails the Agent Session with that error, and leaves no rejection unhandled", () => {
  expect(probe(FAILED_LOAD)).toEqual({
    started: "running",
    state: "failed",
    error: "the Agent SDK could not be loaded",
    unhandled: [],
  });
});
