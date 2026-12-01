// Q4: is permissionMode "auto" accepted, and what happens when auto mode would block?
// Probe: one harmless, non-read-only-to-the-classifier shell command (`date`), plus a
// tool call that the classifier is likely to refuse is avoided entirely - we only record
// whether canUseTool is consulted at all in auto mode. Nothing destructive is run.
import { query } from "@anthropic-ai/claude-agent-sdk";

const canUseToolCalls: Array<{ tool: string; input: unknown }> = [];

for await (const m of query({
  prompt: "Run the shell command `date +%Y` and reply with only the year.",
  options: {
    maxTurns: 3,
    permissionMode: "auto",
    canUseTool: async (toolName, input) => {
      canUseToolCalls.push({ tool: toolName, input });
      return { behavior: "allow", updatedInput: input } as any;
    },
  },
})) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
    console.log("INIT model:", JSON.stringify((m as any).model));
    console.log("INIT capabilities:", JSON.stringify((m as any).capabilities ?? null).slice(0, 200));
  }
  if (m.type === "system" && m.subtype === "status") {
    console.log("STATUS:", JSON.stringify(m).slice(0, 300));
  }
  if (m.type === "assistant") {
    const blocks = ((m as any).message?.content ?? []).map((b: any) =>
      b.type === "tool_use" ? { tool_use: b.name, input: b.input } : { [b.type]: (b.text ?? "").slice(0, 150) });
    console.log("ASSISTANT:", JSON.stringify(blocks));
  }
  if (m.type === "user") {
    console.log("USER(tool result):", JSON.stringify((m as any).message?.content).slice(0, 400));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 300) }));
  }
}

console.log("CANUSE_TOOL_CALLS:", JSON.stringify(canUseToolCalls));
