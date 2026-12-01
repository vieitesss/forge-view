// Q1: does @anthropic-ai/claude-agent-sdk install and does query() run under Bun?
// Proof: this file is executed with `bun run`, and it prints the Bun runtime plus
// the message types and final result of one tiny query.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { pick } from "./lib.ts";

console.log("runtime:", { bun: (globalThis as any).Bun?.version, node: process.versions.node, execPath: process.execPath });
console.log("ANTHROPIC_API_KEY:", process.env.ANTHROPIC_API_KEY ?? "<unset>");

const seen: string[] = [];
let result: any;
for await (const m of query({ prompt: "Reply with exactly: bun-ok", options: { maxTurns: 1 } })) {
  seen.push(m.type);
  const p = pick(m);
  if (m.type === "result") result = p;
  if (m.type === "system") console.log("MSG:", JSON.stringify(p));
}
console.log("MESSAGE_TYPES:", JSON.stringify(seen));
console.log("RESULT:", JSON.stringify(result));
