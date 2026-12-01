// Shared helpers for the sdk-smoke spike. Kept tiny on purpose: every query is
// one short prompt with a small maxTurns to bound usage.
export function banner(q: string, line: string) {
  console.log(`\n### ${q}: ${line}`);
}

export function log(o: unknown) {
  console.log(JSON.stringify(o, null, 2));
}

export function pick(m: any): Record<string, unknown> {
  switch (m.type) {
    case "system":
      return { type: "system", subtype: m.subtype, ...(m.subtype === "init" ? {
        model: m.model, permissionMode: m.permissionMode, apiKeySource: m.apiKeySource,
        session_id: m.session_id, apiKeySourceRaw: m.apiKeySource,
        slash_commands_count: m.slash_commands?.length,
        tools_count: m.tools?.length, effort: m.effort,
      } : {}) };
    case "assistant":
      return { type: "assistant", text: (m.message?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("").slice(0, 400) };
    case "stream_event":
      return { type: "stream_event", event: m.event?.type, delta: m.event?.delta?.type, text: m.event?.delta?.text };
    case "result":
      return { type: "result", subtype: m.subtype, is_error: m.is_error, result: (m.result ?? "").slice(0, 400), session_id: m.session_id, num_turns: m.num_turns, total_cost_usd: m.total_cost_usd, modelUsage: Object.keys(m.modelUsage ?? {}) };
    default:
      return { type: m.type, subtype: m.subtype };
  }
}
