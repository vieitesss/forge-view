// Q6 step B: a separate process resumes the session created by q6-resume-a.ts and must
// recall the codeword that was only ever in that session's history.
import { readFileSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";

const sessionId = readFileSync("/tmp/sdk-smoke-session-id.txt", "utf8").trim();
console.log("RESUMING session_id:", sessionId);

for await (const m of query({
  prompt: "What was the codeword I asked you to remember? Reply with just the codeword.",
  options: { maxTurns: 1, resume: sessionId, settingSources: [] },
})) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT session_id:", (m as any).session_id);
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 200), session_id: (m as any).session_id }));
  }
}
