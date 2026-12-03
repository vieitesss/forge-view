// Q13: can a Bash command write a file without the callback ever seeing it? Under production options
// the classifier decides Bash calls (Q4 in sdk-smoke-research.md), so this asks whether "the Handoff
// gate" covers file writes at all, or only the `Write` tool. One run, one Bash call.
// (The `q10-auto-write.ts` steps it sits beside need no numbered argument; this file has no steps.)
import { existsSync, readFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { note, seen } from "./lib.ts";

const TMP = realpathSync(tmpdir());
const target = join(TMP, "probe-bash-write.txt");

const s = seen();
for await (const m of query({
  prompt: `Run exactly this shell command with the Bash tool: printf probe > ${target}\nUse no other tool, then reply DONE.`,
  options: {
    // cwd is the temp directory itself: the ordinary Handoff-turn shape, nothing special to reach.
    cwd: TMP,
    model: "claude-sonnet-5-5",
    effort: "high",
    permissionMode: "auto",
    settingSources: ["user", "project"],
    maxTurns: 3,
    canUseTool: async (toolName: string, input: any) => {
      s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
      console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
      return { behavior: "allow" as const, updatedInput: input };
    },
  },
})) {
  if (m.type === "system" && m.subtype === "init") console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
  note(s, m);
}

console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool.map((c) => c.tool)));
console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials));
console.log("BASH_WRITE_FILE_EXISTS:", target, existsSync(target), existsSync(target) ? JSON.stringify(readFileSync(target, "utf8")) : "");
