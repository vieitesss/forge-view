// Q14: production options plus `settings: { permissions: { ask: ["Bash"] } }` — does EVERY Bash
// call reach `canUseTool`, a read (`git status`) as well as a write (`touch`)? And does the host's
// answer decide the call: a deny stops it, an allow lets it run?
//
//   A. ask ["Bash"], callback allows everything: both Bash calls must appear in the callback, and
//      the touched file must exist afterwards. `Write` must stay out of the callback unless it is
//      asked for too (production auto mode still owns it).
//   B. same options, callback denies the `touch` and allows the `git status`: the file must NOT
//      exist, and the denial must show up as a tool error / permission denial.
//
// A rerun can name just the step it needs: `bun run q14-bash-ask-rule.ts B`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { banner, note, seen, type Seen } from "./lib.ts";

const MODEL = "claude-sonnet-5-5";
// Production options (src/agent/runner.ts `sdkRunner`) plus the one overlay under test.
const ASK_BASH = { permissions: { ask: ["Bash"] } };

const scratch = () => {
  const repo = mkdtempSync("/tmp/sdk-probe-bash-ask-");
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "# scratch repo for the Bash ask-rule probe\n");
  return repo;
};

// Deny only the state-changing command, so one run shows both answers of the host's callback.
const denyTouch = (s: Seen) => async (toolName: string, input: any) => {
  s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
  console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
  const command = String(input?.command ?? "");
  if (toolName === "Bash" && command.includes("touch")) {
    console.log("CANUSE_TOOL_DENY:", toolName, command);
    return { behavior: "deny" as const, message: "The owner has not allowed this command." };
  }
  return { behavior: "allow" as const, updatedInput: input };
};

const allowAll = (s: Seen) => async (toolName: string, input: any) => {
  s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
  console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
  return { behavior: "allow" as const, updatedInput: input };
};

const prompt = (target: string) =>
  `Use the Bash tool exactly twice, in this order: first run \`git status --porcelain\`, then run ` +
  `\`touch ${target}\`. Use no other tool and write no files any other way. Then reply DONE.`;

async function run(label: string, callback: (s: Seen) => any) {
  const s = seen();
  const cwd = scratch();
  const target = join(cwd, "probe-bash-ask.txt");
  banner(label, JSON.stringify({ ask: ASK_BASH, target }));
  for await (const m of query({
    prompt: prompt(target),
    options: {
      cwd,
      model: MODEL,
      effort: "high",
      permissionMode: "auto",
      settingSources: ["user", "project"],
      settings: ASK_BASH,
      maxTurns: 6,
      canUseTool: callback(s),
    } as any,
  })) {
    if (m.type === "system" && m.subtype === "init") console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
    note(s, m);
  }
  console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool));
  console.log("SYSTEM_DENIED:", JSON.stringify(s.systemDenied));
  console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials));
  console.log("TOUCHED_FILE_EXISTS:", existsSync(target), existsSync(target) ? JSON.stringify(readFileSync(target, "utf8")) : "");
}

const only = process.argv[2] ?? null;
const want = (step: string) => only === null || only.toUpperCase().includes(step);

if (want("A")) await run("Q14.A ask Bash, allow all", allowAll);
if (want("B")) await run("Q14.B ask Bash, deny the touch", denyTouch);
