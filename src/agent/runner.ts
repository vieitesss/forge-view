// The seam between an Agent Session and the Claude Agent SDK (docs/adr/0001): one prompt in,
// the run's events out. The registry and its tests only know these events, so the SDK's
// message shapes stay on this side and a test runner can stand in for the real one.

import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

import { query, type SDKAssistantMessage, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/** A tool call the run refused or the owner denied. The website reports these; it never approves one. */
export interface DeniedAction {
  /** The SDK's id for the tool call, so one denial reported twice stays one action. */
  id: string;
  tool: string;
  input: Record<string, unknown>;
  /** The message the model got instead; null when the SDK only listed the call. */
  message: string | null;
}

/** One option the agent offers for a question it asks the owner. */
export interface AgentQuestionOption {
  label: string;
  description?: string;
}

/** A question the agent asked with `AskUserQuestion`, as the tool carries it. */
export interface AgentQuestion {
  question: string;
  /** The short label the tool shows above the question. */
  header: string;
  multiSelect: boolean;
  options: AgentQuestionOption[];
}

/** The owner's answers, keyed by question text, valued with the chosen option's `label`. */
export type AgentAnswers = Record<string, string>;

export type AgentEvent =
  /** The SDK session id, as soon as the run knows it: `claude --resume <id>` resumes it. */
  | { type: "session-id"; id: string }
  | { type: "denied"; denial: DeniedAction }
  /** The file a Handoff turn's `Write` named, as the tool named it. */
  | { type: "wrote"; path: string }
  /** The run's final result: the one line the prompt asks for, or the answer a Thread shows. */
  | { type: "result"; text: string }
  | { type: "error"; message: string };

export interface AgentRunOptions {
  /** An empty temp directory; the agent moves itself into the repository's checkout. */
  cwd: string;
  /** The session to continue, so a Thread keeps its history across turns. */
  resume?: string;
  /**
   * Puts the run's question to the owner and resolves with their answers. Without it the run has
   * no one to ask, so `AskUserQuestion` is refused, as a one-shot run does. Every other tool call is
   * left to auto mode, as the owner's own Claude Code session leaves it (docs/adr/0005).
   */
  ask?: (questions: AgentQuestion[]) => Promise<AgentAnswers>;
  /**
   * The turn is a Handoff: its `Write` names the one document it leaves for the owner, reported as
   * `wrote` so the Handoff line can show where it landed. Every other turn reports no write.
   */
  handoff?: boolean;
}

export interface AgentRunner {
  run(prompt: string, options: AgentRunOptions): AsyncIterable<AgentEvent>;
}

/** ADR 0001: the owner's model, at the effort they chose, on their own Claude login. */
const MODEL = "claude-sonnet-5-5";

/** The tool a Handoff writes its document with: the stream names it, and its path is the document's. */
const WRITE = "Write";

/**
 * The directory a Handoff's prompt names for its document: the OS temp directory, by its real path,
 * so a link inside it leads nowhere else. The prompt says where to write; the `Write` itself is no
 * longer limited to it (docs/adr/0005).
 */
export function handoffDirectory(): string {
  return realpathSync(tmpdir());
}

/** The tool whose question only a host can answer; a run with no host is refused it. */
const ASK_USER_QUESTION = "AskUserQuestion";

const ASK_USER_QUESTION_DENIED =
  "Nobody can answer this question: this session has no one watching. Decide the best answer " +
  "yourself, the way the prompt's rules point, and note the choice in your final one-line result.";

/**
 * Writes a refusal into the denials already recorded, so one call reported twice stays one entry.
 * The SDK reports a denial twice: the event carries the message, the result carries the input.
 */
export const recordDenial = (denials: DeniedAction[], denial: DeniedAction): void => {
  const recorded = denials.find((entry) => entry.id === denial.id);
  if (!recorded) {
    denials.push(denial);
    return;
  }
  recorded.tool = denial.tool;
  if (Object.keys(denial.input).length > 0) recorded.input = denial.input;
  recorded.message = denial.message ?? recorded.message;
};

/**
 * The questions `AskUserQuestion` carries, as far as the input can be trusted: a malformed entry is
 * dropped rather than shown to the owner. Ids and answer keys are the question text the model sent,
 * so an answer that comes back is keyed exactly as the tool expects it.
 */
const questionsOf = (input: Record<string, unknown>): AgentQuestion[] => {
  if (!Array.isArray(input.questions)) return [];
  const questions: AgentQuestion[] = [];
  for (const entry of input.questions) {
    if (typeof entry !== "object" || entry === null) continue;
    const { question, header, multiSelect, options } = entry as Partial<AgentQuestion>;
    if (typeof question !== "string" || typeof header !== "string") continue;
    questions.push({
      question,
      header,
      multiSelect: multiSelect === true,
      options: Array.isArray(options)
        ? options.filter((option) => typeof option?.label === "string").map((option) => ({ ...option }))
        : [],
    });
  }
  return questions;
};

/**
 * The document a Handoff turn's `Write` names, read from the assistant message that made the call:
 * auto mode lets the write through without asking this runner, so the stream is where the path is.
 */
const wroteOf = (message: SDKAssistantMessage): AgentEvent[] => {
  const events: AgentEvent[] = [];
  for (const block of message.message.content) {
    if (block.type !== "tool_use" || block.name !== WRITE) continue;
    const input = block.input;
    if (typeof input !== "object" || input === null) continue;
    const path = (input as Record<string, unknown>)["file_path"];
    if (typeof path === "string") events.push({ type: "wrote", path });
  }
  return events;
};

/** What one SDK message tells the registry; a message it does not need gives nothing. */
const eventsOf = (message: SDKMessage, handoff: boolean): AgentEvent[] => {
  if (message.type === "assistant") return handoff ? wroteOf(message) : [];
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
        // Every run is auto mode, a Thread's turn included: the classifier is the only gate on a
        // call, so no tool is withheld and no `ask` rule is passed (docs/adr/0005).
        permissionMode: "auto",
        settingSources: ["user", "project"],
        ...(options.resume === undefined ? {} : { resume: options.resume }),
        canUseTool: async (toolName, input) => {
          if (toolName !== ASK_USER_QUESTION) return { behavior: "allow", updatedInput: input };
          const ask = options.ask;
          const questions = questionsOf(input);
          if (ask === undefined || questions.length === 0) {
            return { behavior: "deny", message: ASK_USER_QUESTION_DENIED };
          }
          // The answers ride back on the call's input, and the run carries on with them.
          const answers = await ask(questions);
          return { behavior: "allow", updatedInput: { ...input, answers } };
        },
      },
    })) {
      yield* eventsOf(message, options.handoff === true);
    }
  },
};
