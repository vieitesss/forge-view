// Q4d: headless default mode with NO canUseTool: what happens to an action that would need
// approval? Probe: write a harmless file outside the working directory.
import { existsSync, rmSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";

const TARGET = "/tmp/sdk-smoke-headless-deny.txt";
if (existsSync(TARGET)) rmSync(TARGET);

for await (const m of query({
  prompt: `Use the Write tool to create the file ${TARGET} containing the single line hello. Then reply with just: done`,
  options: { maxTurns: 3, settingSources: [] },
})) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
  }
  if (m.type === "assistant") {
    const blocks = ((m as any).message?.content ?? []).map((b: any) =>
      b.type === "tool_use" ? { tool_use: b.name } : { [b.type]: (b.text ?? "").slice(0, 200) });
    console.log("ASSISTANT:", JSON.stringify(blocks).slice(0, 400));
  }
  if (m.type === "user") {
    console.log("TOOL_RESULT:", JSON.stringify((m as any).message?.content).slice(0, 500));
  }
  if (m.type === "system" && m.subtype === "permission_denied") {
    console.log("PERMISSION_DENIED_MSG:", JSON.stringify(m).slice(0, 400));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 200) }));
    console.log("RESULT permission_denials:", JSON.stringify((m as any).permission_denials ?? null).slice(0, 400));
  }
}
console.log("FILE_EXISTS_AFTER:", existsSync(TARGET));
