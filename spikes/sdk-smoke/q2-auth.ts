// Q2: does it authenticate with the existing Claude Code login and no API key?
// Proof: ANTHROPIC_API_KEY is unset in the environment; the query still succeeds and
// the init message reports where the credential came from.
import { query } from "@anthropic-ai/claude-agent-sdk";

console.log("ANTHROPIC_API_KEY:", JSON.stringify(process.env.ANTHROPIC_API_KEY ?? null));

for await (const m of query({ prompt: "Say: auth-ok", options: { maxTurns: 1 } })) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT apiKeySource:", JSON.stringify((m as any).apiKeySource));
    console.log("INIT model:", JSON.stringify((m as any).model));
    console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
    console.log("INIT session_id:", (m as any).session_id);
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result }));
  }
}
