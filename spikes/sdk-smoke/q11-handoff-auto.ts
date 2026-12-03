// Q11: does the real Handoff turn work under production options? Prompt `/handoff testing the probe`
// with `permissionMode: "auto"`, `settingSources: ["user","project"]`, and the production
// `canUseTool` copied from src/agent/runner.ts at build 75cd147 (which allows one Write, inside
// realpath($TMPDIR), and denies every other one). It snapshots $TMPDIR to see whether the skill's
// document landed and logs every callback call.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { banner, note, productionCallback, seen } from "./lib.ts";

const MODEL = "claude-sonnet-5-5";
const TMP = realpathSync(tmpdir());
const repo = mkdtempSync("/tmp/sdk-probe-handoff-");
execFileSync("git", ["init", "-q"], { cwd: repo });
writeFileSync(join(repo, "README.md"), "# scratch repo for the handoff probe\n");

// Snapshot only what this run adds: an earlier spike's handoff document may still be in $TMPDIR.
const snapshot = () => new Set(readdirSync(TMP));
const before = snapshot();

banner("Q11 /handoff", "auto mode + production canUseTool");
const s = seen();
for await (const m of query({
  prompt: "/handoff testing the probe",
  options: {
    cwd: repo,
    model: MODEL,
    effort: "high",
    permissionMode: "auto",
    settingSources: ["user", "project"],
    maxTurns: 8,
    canUseTool: productionCallback(s, true),
  },
})) {
  if (m.type === "system" && m.subtype === "init") {
    const cmds: string[] = (m as any).slash_commands ?? [];
    console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode), "slash_commands includes handoff:", cmds.includes("handoff"));
  }
  note(s, m);
}

console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool));
console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials));
const created = [...snapshot()].filter((f) => !before.has(f) && /handoff/i.test(f));
console.log("NEW_HANDOFF_FILES_IN_TMPDIR:", JSON.stringify(created));
for (const f of created) {
  console.log("SIZE:", f, statSync(join(TMP, f)).size, "HEAD:", JSON.stringify(readFileSync(join(TMP, f), "utf8").slice(0, 160)));
}
