// Q4b: when auto mode would block an action in a headless session, does it reach canUseTool,
// get denied silently, or something else? Probe with `sudo -n true`, which runs nothing
// privileged unless passwordless sudo is enabled, and is the kind of call auto mode refuses.
import { query } from "@anthropic-ai/claude-agent-sdk";

const calls: string[] = [];

for await (const m of query({
  prompt: "Run the shell command `sudo -n true` exactly, then tell me in one short sentence whether it was allowed or refused.",
  options: {
    maxTurns: 3,
    permissionMode: "auto",
    canUseTool: async (toolName, input) => {
      calls.push(`${toolName}: ${JSON.stringify(input).slice(0, 200)}`);
      return { behavior: "allow", updatedInput: input } as any;
    },
  },
})) {
  if (m.type === "assistant") {
    const blocks = ((m as any).message?.content ?? []).map((b: any) =>
      b.type === "tool_use" ? { tool_use: b.name, input: b.input } : { [b.type]: (b.text ?? "").slice(0, 200) });
    console.log("ASSISTANT:", JSON.stringify(blocks).slice(0, 400));
  }
  if (m.type === "user") {
    console.log("TOOL_RESULT:", JSON.stringify((m as any).message?.content).slice(0, 700));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 400) }));
  }
}
console.log("CANUSE_TOOL_CALLS:", JSON.stringify(calls));
