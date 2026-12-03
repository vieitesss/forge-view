// Shared helpers for the sdk-smoke spike. Kept tiny on purpose: every query is
// one short prompt with a small maxTurns to bound usage.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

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

/* --- Q10–Q12: the permission probes ------------------------------------------------------- */
// Three observations decide every permission question here: did `canUseTool` run, what did the
// SDK book as a denial, and does the file exist afterwards. `note` logs them, `record` collects
// the callback calls.

export type Seen = {
  canUseTool: Array<{ tool: string; input: string }>;
  systemDenied: unknown[];
  resultDenials: Array<{ tool: string; input: string }>;
};

export const seen = (): Seen => ({ canUseTool: [], systemDenied: [], resultDenials: [] });

/** One SDK message, logged the way a permission probe needs it. */
export function note(s: Seen, m: any) {
  if (m.type === "assistant") {
    const calls = (m.message?.content ?? []).filter((b: any) => b.type === "tool_use")
      .map((b: any) => ({ tool: b.name, input: JSON.stringify(b.input ?? {}).slice(0, 180) }));
    if (calls.length) console.log("ASSISTANT_TOOL_USE:", JSON.stringify(calls));
    const text = (m.message?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    if (text) console.log("ASSISTANT_TEXT:", text.slice(0, 240));
  }
  if (m.type === "user") {
    console.log("TOOL_RESULT:", JSON.stringify(m.message?.content ?? "").slice(0, 320));
  }
  if (m.type === "system" && m.subtype === "permission_denied") {
    const d = { tool: m.tool_name, reason_type: m.decision_reason_type ?? null, reason: m.decision_reason ?? null, message: (m as any).message ?? null };
    s.systemDenied.push(d);
    console.log("SYSTEM_PERMISSION_DENIED:", JSON.stringify(d));
  }
  if (m.type === "result") {
    s.resultDenials = ((m as any).permission_denials ?? []).map((x: any) => ({
      tool: x.tool_name, input: JSON.stringify(x.tool_input ?? {}).slice(0, 180),
    }));
    console.log("RESULT:", JSON.stringify({
      subtype: (m as any).subtype, is_error: (m as any).is_error, num_turns: (m as any).num_turns,
      result: ((m as any).result ?? "").slice(0, 300), permission_denials: s.resultDenials,
    }));
  }
}

/** A `canUseTool` that records every call and allows it. */
export const record = (s: Seen) => async (toolName: string, input: any) => {
  s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
  console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
  return { behavior: "allow" as const, updatedInput: input };
};

/* --- The production callback, copied from forge-view src/agent/runner.ts at 75cd147 --------- */
// Kept verbatim so Q11/Q12 measure the real Handoff gate and not a paraphrase of it.

const WRITE = "Write";
const NO_WRITE = "This turn writes no files: answer from what you read, and say what you would change.";
const HANDOFF_WRITE = "A Handoff writes one file only: its document, inside the temp directory.";
const ASK_USER_QUESTION = "AskUserQuestion";
const ASK_USER_QUESTION_DENIED = "No one is here to answer this question: say what you would ask instead.";

export type WriteDecision = { behavior: "allow"; path: string } | { behavior: "deny"; message: string };

const landing = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return join(realpathSync(dirname(resolve(path))), basename(path));
  }
};

export function writeDecision(handoff: boolean, input: Record<string, unknown>): WriteDecision {
  if (!handoff) return { behavior: "deny", message: NO_WRITE };
  const path = input["file_path"];
  if (typeof path !== "string") return { behavior: "deny", message: HANDOFF_WRITE };
  let root: string;
  let full: string;
  try {
    root = realpathSync(tmpdir());
    full = landing(path);
  } catch {
    return { behavior: "deny", message: HANDOFF_WRITE };
  }
  if (!full.startsWith(root + sep)) return { behavior: "deny", message: HANDOFF_WRITE };
  return { behavior: "allow", path };
}

/** The production `canUseTool` for a Handoff turn: the gate `writeDecision` guards. */
export const productionCallback = (s: Seen, handoff: boolean) => async (toolName: string, input: any) => {
  s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
  console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
  if (toolName === WRITE) {
    const decision = writeDecision(handoff, input);
    if (decision.behavior === "deny") {
      console.log("CANUSE_TOOL_DENY:", toolName, decision.message);
      return { behavior: "deny" as const, message: decision.message };
    }
    console.log("CANUSE_TOOL_ALLOW_WRITE:", decision.path);
    return { behavior: "allow" as const, updatedInput: input };
  }
  if (toolName !== ASK_USER_QUESTION) return { behavior: "allow" as const, updatedInput: input };
  return { behavior: "deny" as const, message: ASK_USER_QUESTION_DENIED };
};
