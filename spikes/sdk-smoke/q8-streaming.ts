// Q8: do messages stream incrementally, i.e. are partial text deltas available while the
// turn is still running, so a server could forward them to a web page?
import { query } from "@anthropic-ai/claude-agent-sdk";

const t0 = Date.now();
let deltas: Array<{ t: number; text: string }> = [];
let assistantWhole: { t: number; text: string } | null = null;
let resultAt = 0;
let sawStreamEvent = false;

for await (const m of query({
  prompt: "Count from 1 to 12 in words, separated by spaces, on one line. Nothing else.",
  options: { maxTurns: 1, includePartialMessages: true, settingSources: [] },
})) {
  if (m.type === "stream_event") {
    sawStreamEvent = true;
    const ev: any = (m as any).event;
    if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") {
      deltas.push({ t: Date.now() - t0, text: ev.delta.text });
    }
  }
  if (m.type === "assistant") {
    const text = ((m as any).message?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    assistantWhole = { t: Date.now() - t0, text: text.slice(0, 200) };
  }
  if (m.type === "result") {
    resultAt = Date.now() - t0;
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 200) }));
  }
}

console.log("SAW_STREAM_EVENT_MESSAGES:", sawStreamEvent);
console.log("DELTA_COUNT:", deltas.length);
console.log("FIRST_5_DELTAS:", JSON.stringify(deltas.slice(0, 5)));
console.log("LAST_DELTA:", JSON.stringify(deltas.at(-1)));
console.log("ASSISTANT_WHOLE_MSG_AT_MS:", assistantWhole?.t, "RESULT_AT_MS:", resultAt);
console.log("DELTA_SPAN_MS:", deltas.length ? deltas.at(-1)!.t - deltas[0].t : null,
  "FIRST_DELTA_MS:", deltas[0]?.t ?? null);
