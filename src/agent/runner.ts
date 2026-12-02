// The seam between an Agent Session and the Claude Agent SDK (docs/adr/0001): one prompt in,
// the run's events out. The registry and its tests only know these events, so the SDK's
// message shapes stay on this side and a test runner can stand in for the real one.

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/** A tool call the run refused. Auto mode blocks these; the website reports, never approves. */
export interface DeniedAction {
  /** The SDK's id for the tool call, so one denial reported twice stays one action. */
  id: string;
  tool: string;
  input: Record<string, unknown>;
  /** The message the model got instead; null when the SDK only listed the call. */
  message: string | null;
}

export type AgentEvent =
  /** The SDK session id, as soon as the run knows it: `claude --resume <id>` resumes it. */
  | { type: "session-id"; id: string }
  | { type: "denied"; denial: DeniedAction }
  /** The run's final result: the one line the prompt asks for. */
  | { type: "result"; text: string }
  | { type: "error"; message: string };

export interface AgentRunOptions {
  /** An empty temp directory; the agent moves itself into the repository's checkout. */
  cwd: string;
}

export interface AgentRunner {
  run(prompt: string, options: AgentRunOptions): AsyncIterable<AgentEvent>;
}

/** ADR 0001: the owner's model, at the effort they chose, on their own Claude login. */
const MODEL = "claude-sonnet-5-5";

/** This one-shot session has no UI, so a question would wait forever. */
const ASK_USER_QUESTION = "AskUserQuestion";
const ASK_USER_QUESTION_DENIED =
  "Nobody can answer this question: this session has no one watching. Decide the best answer " +
  "yourself, the way the prompt's rules point, and note the choice in your final one-line result.";

/** What one SDK message tells the registry; a message it does not need gives nothing. */
const eventsOf = (message: SDKMessage): AgentEvent[] => {
  if (message.type === "system") {
    if (message.subtype === "init") return [{ type: "session-id", id: message.session_id }];
    if (message.subtype === "permission_denied") {
      return [
        {
          type: "denied",
          denial: {
            id: message.tool_use_id,
            tool: message.tool_name,
            input: {},
            message: message.decision_reason ?? message.message,
          },
        },
      ];
    }
    return [];
  }
  if (message.type !== "result") return [];
  const events: AgentEvent[] = message.permission_denials.map((denial) => ({
    type: "denied",
    denial: { id: denial.tool_use_id, tool: denial.tool_name, input: denial.tool_input, message: null },
  }));
  if (message.subtype === "success") {
    events.push({ type: "result", text: message.result });
  } else {
    events.push({ type: "error", message: message.errors.join("; ") || message.subtype });
  }
  return events;
};

/** The real runner: the Claude Agent SDK with ADR 0001's options. */
export const sdkRunner: AgentRunner = {
  async *run(prompt, options) {
    for await (const message of query({
      prompt,
      options: {
        cwd: options.cwd,
        model: MODEL,
        effort: "high",
        permissionMode: "auto",
        settingSources: ["user", "project"],
        canUseTool: async (toolName, input) => {
          if (toolName === ASK_USER_QUESTION) {
            return { behavior: "deny", message: ASK_USER_QUESTION_DENIED };
          }
          return { behavior: "allow", updatedInput: input };
        },
      },
    })) {
      yield* eventsOf(message);
    }
  },
};
