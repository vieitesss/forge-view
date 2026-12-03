// Q12: if auto mode never routes a `Write` to `canUseTool` (Q10/Q11), what is the smallest option
// change that routes Write — and only Write — to the callback while every other tool stays under
// auto mode for that turn? Steps, cheapest first, each one paid run:
//
//   A. `settings: { permissions: { ask: ["Write"] } }` with `permissionMode: "auto"`: an explicit
//      ask rule for one tool, no mode change. Probed with both a Bash call (must stay classifier-
//      decided, i.e. absent from the callback) and a Write (must reach the callback).
//   B. The same ask rule on the real `/handoff` turn with the production callback.
//   D. Does the skill survive with the three other file editors shut: `disallowedTools`
//      ["Edit","MultiEdit","NotebookEdit"] on the same auto-mode Handoff turn.
//   E. And with `Bash` shut too. Bash is how the model learns $TMPDIR, so this is the one that
//      decides whether the disallow list can cover "Bash file writes" as well.
//
// A rerun can name just the steps it needs: `bun run q12-write-ask-rule.ts D`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { banner, note, productionCallback, record, seen, type Seen } from "./lib.ts";

const MODEL = "claude-sonnet-5-5";
const TMP = realpathSync(tmpdir());
const ASK_WRITE = { permissions: { ask: ["Write"] } };

const scratch = () => {
  const repo = mkdtempSync("/tmp/sdk-probe-rule-");
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "# scratch repo for the permission-rule probe\n");
  return repo;
};

const handoffFiles = (before: Set<string>) =>
  [...new Set(readdirSync(TMP))].filter((f) => !before.has(f) && /handoff/i.test(f));

async function run(label: string, prompt: string, options: (s: Seen) => Record<string, unknown>) {
  const s = seen();
  const opts = options(s);
  banner(label, JSON.stringify({ ...opts, canUseTool: "callback" }));
  for await (const m of query({
    prompt,
    options: { cwd: scratch(), model: MODEL, effort: "high", maxTurns: 8, settingSources: ["user", "project"], ...opts } as any,
  })) {
    if (m.type === "system" && m.subtype === "init") console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
    note(s, m);
  }
  console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool.map((c) => c.tool)));
  console.log("SYSTEM_DENIED:", JSON.stringify(s.systemDenied));
  console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials.map((d) => d.tool)));
  return s;
}

// Every step is one paid run, so a rerun can name just the step it needs.
const only = process.argv[2] ?? null;
const want = (step: string) => only === null || only.toUpperCase().includes(step);

// A. The ask rule alone: Write must reach the callback, Bash must not.
if (want("A")) {
  const aTarget = join(TMP, "probe-ask-rule-write.txt");
  await run("Q12.A ask rule + auto",
    `Do two things: run the shell command \`date +%Y\` with the Bash tool, and use the Write tool to create ${aTarget} with the content "probe". Then reply DONE.`,
    (s) => ({ permissionMode: "auto", maxTurns: 4, settings: ASK_WRITE, canUseTool: record(s) }));
  console.log("A_FILE_EXISTS:", existsSync(aTarget), existsSync(aTarget) ? JSON.stringify(readFileSync(aTarget, "utf8").slice(0, 40)) : "");
}

// B. The ask rule on the real Handoff turn, with the production callback.
if (want("B")) {
  const before = new Set(readdirSync(TMP));
  await run("Q12.B /handoff ask rule + auto", "/handoff testing the ask rule",
    (s) => ({ permissionMode: "auto", settings: ASK_WRITE, canUseTool: productionCallback(s, true) }));
  console.log("B_NEW_HANDOFF_FILES:", JSON.stringify(handoffFiles(before)));
}

// D. The three other file editors shut, on the same auto-mode Handoff turn.
if (want("D")) {
  const before = new Set(readdirSync(TMP));
  await run("Q12.D /handoff ask rule + editors disallowed", "/handoff testing editors disallowed",
    (s) => ({
      permissionMode: "auto", settings: ASK_WRITE,
      disallowedTools: ["Edit", "MultiEdit", "NotebookEdit"],
      canUseTool: productionCallback(s, true),
    }));
  console.log("D_NEW_HANDOFF_FILES:", JSON.stringify(handoffFiles(before)));
}

// E. And with Bash too, which is how the model finds $TMPDIR at all.
if (want("E")) {
  const before = new Set(readdirSync(TMP));
  await run("Q12.E /handoff ask rule + Bash disallowed", "/handoff testing Bash disallowed",
    (s) => ({
      permissionMode: "auto", settings: ASK_WRITE,
      disallowedTools: ["Edit", "MultiEdit", "NotebookEdit", "Bash"],
      canUseTool: productionCallback(s, true),
    }));
  const created = handoffFiles(before);
  console.log("E_NEW_HANDOFF_FILES:", JSON.stringify(created));
  for (const f of created) console.log("E_SIZE:", f, statSync(join(TMP, f)).size);
}
