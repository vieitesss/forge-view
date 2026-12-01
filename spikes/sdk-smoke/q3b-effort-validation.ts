// Q3b: is `effort` actually validated, i.e. was "high" accepted rather than silently ignored?
// Proof: an invalid value is rejected up front; "high" passes the same path and the query runs.
import { query } from "@anthropic-ai/claude-agent-sdk";

async function tryEffort(value: unknown) {
  try {
    for await (const m of query({
      prompt: "Say: effort-ok",
      options: { maxTurns: 1, effort: value as any, settingSources: [] },
    })) {
      if (m.type === "result") {
        return { accepted: true, subtype: (m as any).subtype, result: (m as any).result?.slice?.(0, 60) };
      }
    }
    return { accepted: true, subtype: "no-result" };
  } catch (e: any) {
    return { accepted: false, error: String(e?.message ?? e).slice(0, 220) };
  }
}

console.log("effort='banana' ->", JSON.stringify(await tryEffort("banana")));
console.log("effort='high'   ->", JSON.stringify(await tryEffort("high")));
