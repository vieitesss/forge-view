// M2 feasibility smoke test (throwaway, not part of the prototype UI).
//
//   bun prototype/m1/smoke/agent-sdk.ts [owner/repo] [number]
//
// Asks the Claude Agent SDK one question about one real Item through the owner's existing
// Claude Code login, and reports what M2 (Threads) would have to live with: streaming
// shape, wall time, cost, and whether the Item context we can produce fits in a prompt.

import { query } from "@anthropic-ai/claude-agent-sdk";
import { itemDetail } from "../src/data.ts";

const repo = process.argv[2] ?? "firestartr-pro/firestartr";
const number = Number(process.argv[3] ?? 314);
const kind = process.argv[4] === "issue" ? "issue" : "pr";

const started = performance.now();
const detail = await itemDetail(repo, number, kind);
const contextMs = Math.round(performance.now() - started);

const context = [
  `Item: ${detail.item.repo}#${detail.item.number} (${detail.item.kind}, ${detail.item.state})`,
  `Title: ${detail.item.title}`,
  `Links: ${detail.links.map((link) => `${link.closing ? "closes " : "relates to "}${link.target.id}`).join(", ") || "none"}`,
  `Body:\n${detail.body.slice(0, 4000)}`,
].join("\n");

const abort = new AbortController();
const guard = setTimeout(() => abort.abort(), 120_000);

console.log(`Item context: ${context.length} chars, ${detail.comments.length} comments, fetched in ${contextMs} ms\n`);

let text = "";
const promptStart = performance.now();
for await (const message of query({
  prompt: `${context}\n\nIn at most 4 short bullets, say what this PR changes and what a reviewer should check first. Do not use tools.`,
  options: {
    maxTurns: 2,
    allowedTools: [],
    permissionMode: "default",
    cwd: import.meta.dir,
    abortController: abort,
  },
})) {
  if (message.type === "assistant") {
    for (const block of message.message.content) {
      if (block.type === "text") {
        text += block.text;
        process.stdout.write(block.text);
      }
    }
  } else if (message.type === "system") {
    console.log(`[system] ${message.subtype} model=${JSON.stringify("model" in message ? message.model : null)}`);
  } else if (message.type === "result") {
    console.log(
      `\n\n[result] subtype=${message.subtype} turns=${message.num_turns} ms=${message.duration_ms} cost=$${message.total_cost_usd?.toFixed(4) ?? "?"} models=${JSON.stringify(message.modelUsage ? Object.keys(message.modelUsage) : [])}`,
    );
  }
}
clearTimeout(guard);
console.log(`\n[smoke] first token to done: ${Math.round(performance.now() - promptStart)} ms, ${text.length} chars of answer`);
