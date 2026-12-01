// Q7: does the prompt string "/handoff testing the smoke spike" invoke the owner's user
// skill `handoff` (which has disable-model-invocation: true)? It writes a file to $TMPDIR,
// so we snapshot both $TMPDIR and /tmp before and after and diff.
//
// The skill writes outside the working directory, which headless default mode denies unless
// a canUseTool callback approves it, so this run approves tool calls and logs them; run it
// without canUseTool to see the denial behaviour instead.
import { readdirSync, statSync, existsSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";

const TMP = process.env.TMPDIR || "/tmp";
const dirs = [...new Set([TMP, "/tmp"])];
const snapshot = (d: string) => new Set(existsSync(d) ? readdirSync(d) : []);
const before = Object.fromEntries(dirs.map((d) => [d, snapshot(d)]));

console.log("TMPDIR:", TMP, "watching:", JSON.stringify(dirs));

const toolCalls: string[] = [];
const ASK = ["AskUserQuestion"];
for await (const m of query({
  prompt: "/handoff testing the smoke spike",
  options: {
    maxTurns: 20,
    settingSources: ["user"],
    permissionMode: "default",
    canUseTool: async (toolName, input) => {
      if (ASK.includes(toolName)) return { behavior: "deny", message: "not in this probe" } as any;
      toolCalls.push(`${toolName}: ${JSON.stringify(input).slice(0, 180)}`);
      return { behavior: "allow", updatedInput: input } as any;
    },
  },
})) {
  if (m.type === "system" && m.subtype === "init") {
    const cmds: string[] = (m as any).slash_commands ?? [];
    console.log("INIT slash_commands count:", cmds.length, "includes handoff:", cmds.includes("handoff"));
  }
  if (m.type === "assistant") {
    const blocks = ((m as any).message?.content ?? []).map((b: any) =>
      b.type === "tool_use" ? { tool_use: b.name } : { [b.type]: (b.text ?? "").slice(0, 120) });
    console.log("ASSISTANT:", JSON.stringify(blocks).slice(0, 300));
  }
  if (m.type === "user") {
    console.log("TOOL_RESULT:", JSON.stringify((m as any).message?.content).slice(0, 300));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 300), num_turns: (m as any).num_turns }));
  }
}

console.log("APPROVED_TOOL_CALLS:", JSON.stringify(toolCalls));
for (const d of dirs) {
  const created = [...snapshot(d)].filter((f) => !before[d].has(f));
  console.log("NEW_IN", d, JSON.stringify(created));
  for (const f of created.filter((f) => /handoff|hand-off/i.test(f))) {
    try { console.log("SIZE:", `${d}/${f}`, statSync(`${d}/${f}`).size); } catch { /* ignore */ }
  }
}
