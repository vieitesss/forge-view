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

/**
 * One thing an Agent Session did during a turn, as its record keeps it: the text it wrote between
 * its calls, or a tool call it made, stamped with the Clock's time by the lifecycle (docs/adr/0005).
 */
export type ActivityEntry = ActivityAction & { at: number };

/** What the run did, as the stream says it: the Activity before the Clock's time is stamped on it. */
export type ActivityAction = ActivityText | ActivityTool;

/** The text the agent wrote between its calls; empty text is not Activity. */
export interface ActivityText {
  kind: "text";
  text: string;
  /** The assistant message's `parent_tool_use_id`: a subagent's text nests under its call, else null. */
  parent: string | null;
}

/** One tool call: what it worked on, the edit it made, and whether auto mode refused it. */
export interface ActivityTool {
  kind: "tool";
  /** The SDK's id for the call, so a refusal is marked on the call it refused. */
  id: string;
  tool: string;
  /** One line naming what the call works on; null when its input names nothing. */
  target: string | null;
  /** The file an editing call changes; null for every other tool, and for a malformed input. */
  edit: ActivityEdit | null;
  /** Why auto mode refused the call; null unless it did. */
  blocked: string | null;
  /** The assistant message's `parent_tool_use_id`: a subagent's call nests under its call, else null. */
  parent: string | null;
}

/** The file an editing call changes, and the change it made to each part of it. */
export interface ActivityEdit {
  path: string;
  /** One hunk per change: an Edit has one, a MultiEdit one per `edits` item, a Write the whole file. */
  hunks: Array<{ before: string | null; after: string }>;
}

export type AgentEvent =
  /** The SDK session id, as soon as the run knows it: `claude --resume <id>` resumes it. */
  | { type: "session-id"; id: string }
  | { type: "denied"; denial: DeniedAction }
  /** A tool call auto mode refused, so its Activity entry says why. */
  | { type: "blocked"; id: string; tool: string; message: string }
  /** One thing the run did: the text it wrote, or a tool call it made. */
  | { type: "activity"; entry: ActivityAction }
  /** The run's final result: the one line the prompt asks for, or the answer a Thread shows. */
  | { type: "result"; text: string }
  | { type: "error"; message: string };

export interface AgentRunOptions {
  /** An empty temp directory; the agent moves itself into the repository's checkout. */
  cwd: string;
  /** The session to continue, so a Thread keeps its history across turns. */
  resume?: string;
  /**
   * Aborts the run where it stands: the owner stopped it. The stream may still say something as it
   * winds down, and the record it drove takes nothing more from it (docs/adr/0005).
   */
  signal?: AbortSignal;
  /**
   * Puts the run's question to the owner and resolves with their answers. Without it the run has
   * no one to ask, so `AskUserQuestion` is refused, as a one-shot run does. Every other tool call is
   * left to auto mode, as the owner's own Claude Code session leaves it (docs/adr/0005).
   */
  ask?: (questions: AgentQuestion[]) => Promise<AgentAnswers>;
}

export interface AgentRunner {
  run(prompt: string, options: AgentRunOptions): AsyncIterable<AgentEvent>;
}

/** ADR 0001: the owner's model, at the effort they chose, on their own Claude login. */
const MODEL = "claude-sonnet-5-5";

/** The tool a call writes a whole file with: its `file_path` is the path and its `content` the edit. */
export const WRITE = "Write";

/** The tool a call edits one part of a file with: `old_string` becomes `new_string`. */
const EDIT = "Edit";

/** The tool a call makes several such edits with, one per `edits` item. */
const MULTI_EDIT = "MultiEdit";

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
 * What one assistant message shows the Agent Panel: the text it wrote between its calls, and each
 * call itself. Auto mode lets a call through without asking this runner, so the stream is where the
 * Activity is (docs/adr/0005). A message the SDK shapes differently is no Activity, never a failure.
 */
const activityOf = (message: SDKAssistantMessage): AgentEvent[] => {
  const content: unknown = message.message?.content;
  if (!Array.isArray(content)) return [];
  const parent = message.parent_tool_use_id ?? null;
  const events: AgentEvent[] = [];
  for (const block of content) {
    // An element the SDK shaped differently is no Activity: it is skipped, never a failure.
    if (typeof block !== "object" || block === null) continue;
    if (block.type === "text") {
      if (typeof block.text !== "string" || block.text === "") continue;
      events.push({ type: "activity", entry: { kind: "text", text: block.text, parent } });
      continue;
    }
    if (block.type !== "tool_use") continue;
    const input: Record<string, unknown> = typeof block.input === "object" && block.input !== null ? block.input : {};
    events.push({
      type: "activity",
      entry: {
        kind: "tool",
        id: block.id,
        tool: block.name,
        target: targetOf(input),
        edit: editOf(block.name, input),
        blocked: null,
        parent,
      },
    });
  }
  return events;
};

/** The input keys a call names what it works on with, in the order the one line prefers them. */
const TARGET_KEYS = ["command", "file_path", "notebook_path", "pattern", "url", "query", "description", "skill"];

/** The one line naming what a call works on: the first string among its input's keys, whatever it holds. */
const targetOf = (input: Record<string, unknown>): string | null => {
  for (const key of TARGET_KEYS) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const line = value.replace(/\s+/gu, " ").trim();
    if (line !== "") return line;
  }
  return null;
};

/** The edit a call makes, when it makes one: which file, and the change to each part of it. */
const editOf = (tool: string, input: Record<string, unknown>): ActivityEdit | null => {
  const path = input["file_path"];
  if (typeof path !== "string") return null;
  if (tool === WRITE) {
    const after = input["content"];
    return typeof after === "string" ? { path, hunks: [{ before: null, after }] } : null;
  }
  if (tool === EDIT) {
    const hunk = hunkOf(input);
    return hunk === null ? null : { path, hunks: [hunk] };
  }
  if (tool !== MULTI_EDIT || !Array.isArray(input["edits"])) return null;
  const hunks: Array<{ before: string; after: string }> = [];
  for (const item of input["edits"]) {
    const hunk = hunkOf(item);
    // One malformed change makes the whole input malformed: no guess at what the call meant.
    if (hunk === null) return null;
    hunks.push(hunk);
  }
  return { path, hunks };
};

/** One change: the text replaced and what replaced it, when the input carries both. */
const hunkOf = (input: unknown): { before: string; after: string } | null => {
  if (typeof input !== "object" || input === null) return null;
  const { old_string: before, new_string: after } = input as Record<string, unknown>;
  return typeof before === "string" && typeof after === "string" ? { before, after } : null;
};

/** What auto mode's refusal says when the SDK gives no reason of its own. */
const BLOCKED = "auto mode refused this call";

/** What one SDK message tells the registry; a message it does not need gives nothing. */
const eventsOf = (message: SDKMessage): AgentEvent[] => {
  if (message.type === "assistant") return activityOf(message);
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
        {
          type: "blocked",
          id: message.tool_use_id,
          tool: message.tool_name,
          message: message.decision_reason ?? message.message ?? BLOCKED,
        },
      ];
    }
    return [];
  }
  if (message.type !== "result") return [];
  const events: AgentEvent[] = [];
  for (const denial of message.permission_denials) {
    events.push({
      type: "denied",
      denial: { id: denial.tool_use_id, tool: denial.tool_name, input: denial.tool_input, message: null },
    });
    // The result lists the refusal with its input and no reason of its own: its call keeps the reason it was first given.
    events.push({ type: "blocked", id: denial.tool_use_id, tool: denial.tool_name, message: BLOCKED });
  }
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
    // The record stops a run through its signal, and the SDK stops one through a controller of its
    // own: linking them here keeps the SDK's abort surface on this side of the seam. The link lives
    // as long as the run does, and a controller aborted after it ended stops nothing.
    const controller = new AbortController();
    if (options.signal?.aborted === true) controller.abort();
    else options.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    for await (const message of query({
      prompt,
      options: {
        cwd: options.cwd,
        model: MODEL,
        effort: "high",
        abortController: controller,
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
      yield* eventsOf(message);
    }
  },
};
