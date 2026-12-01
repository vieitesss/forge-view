// Q6 step A: create a session, remember a fact in it, and print the session_id.
// Step B (q6-resume-b.ts) runs as a separate process and resumes by that id.
import { writeFileSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";

const SID_FILE = "/tmp/sdk-smoke-session-id.txt";
const SECRET = "zebra-42";

for await (const m of query({
  prompt: `Remember this codeword for later: ${SECRET}. Reply with just: stored`,
  options: { maxTurns: 1, settingSources: [] },
})) {
  if (m.type === "system" && m.subtype === "init") {
    console.log("INIT session_id:", (m as any).session_id);
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 100), session_id: (m as any).session_id }));
    writeFileSync(SID_FILE, (m as any).session_id);
    console.log("WROTE_SESSION_ID_TO:", SID_FILE);
  }
}
