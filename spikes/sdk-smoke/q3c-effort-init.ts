// Q3c: what does the init message actually carry about effort? Dump its keys and any
// effort-ish values so acceptance of effort:"high" can be judged from the wire, not a guess.
// Run with no argument to see the same field with no effort set: the two runs are the proof.
import { query } from "@anthropic-ai/claude-agent-sdk";

const effort = process.argv[2];
console.log("EFFORT_ARG:", JSON.stringify(effort ?? null));

for await (const m of query({
  prompt: "Say: effort-probe",
  options: { maxTurns: 1, model: "claude-sonnet-5-5", ...(effort ? { effort } : {}), settingSources: [] } as any,
})) {
  if (m.type === "system" && m.subtype === "init") {
    const init: any = m;
    console.log("INIT_KEYS:", JSON.stringify(Object.keys(init).sort()));
    const effortish = Object.fromEntries(Object.entries(init).filter(([k, v]) => /effort|think/i.test(k) || (typeof v === "string" && /^(low|medium|high|xhigh|max)$/.test(v))));
    console.log("EFFORTISH:", JSON.stringify(effortish));
    console.log("model:", JSON.stringify(init.model));
    console.log("thinking:", JSON.stringify(init.thinking ?? null).slice(0, 200));
  }
  if (m.type === "result") {
    const mu: any = Object.values((m as any).modelUsage ?? {})[0] ?? {};
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 80) }));
    console.log("SONNET_THINKING_TOKENS:", mu.thinkingTokens, "output:", mu.outputTokens);
  }
}
