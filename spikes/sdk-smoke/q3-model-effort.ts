// Q3: are model "claude-sonnet-5-5" and effort "high" accepted, and what model does the init message report?
import { query } from "@anthropic-ai/claude-agent-sdk";

for await (const m of query({
  prompt: "Say: model-ok",
  options: { maxTurns: 1, model: "claude-sonnet-5-5", effort: "high" } as any,
})) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT model:", JSON.stringify((m as any).model));
    console.log("INIT effort:", JSON.stringify((m as any).effort));
    console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({
      subtype: m.subtype, is_error: m.is_error, result: (m as any).result,
      modelUsage: (m as any).modelUsage,
    }));
  }
}
