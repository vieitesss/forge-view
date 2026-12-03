// The seam between an Agent Session and the Claude Agent SDK (docs/adr/0001): one prompt in,
// the run's events out. The registry and its tests only know these events, so the SDK's
// message shapes stay on this side and a test runner can stand in for the real one.

import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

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
  /** The file a Handoff turn's approved write left, as the tool named it. */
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
   * no one to ask, so `AskUserQuestion` is refused, as a one-shot run does.
   */
  ask?: (questions: AgentQuestion[]) => Promise<AgentAnswers>;
  /**
   * The turn is a Handoff: it may write the one document its skill leaves in the temp directory,
   * and nothing else. Every other turn leaves its writes to auto mode's classifier, which decides
   * them without asking this runner.
   */
  handoff?: boolean;
}

export interface AgentRunner {
  run(prompt: string, options: AgentRunOptions): AsyncIterable<AgentEvent>;
}

/** ADR 0001: the owner's model, at the effort they chose, on their own Claude login. */
const MODEL = "claude-sonnet-5-5";

/** The one tool a Handoff turn may use, and only for the document its skill leaves behind. */
const WRITE = "Write";

/** The write tools a Handoff turn is not offered: its one document is the only thing it writes. */
const HANDOFF_DISALLOWED_TOOLS = ["Edit", "MultiEdit", "NotebookEdit"];

/**
 * Auto mode's classifier decides a `Write` without asking this runner, so an ask rule is the only
 * way a Handoff turn's document reaches `canUseTool`; the rule names `Write` alone, leaving every
 * other tool to the classifier as an ordinary turn does.
 */
const HANDOFF_SETTINGS = { permissions: { ask: [WRITE] } };

/** What the model is told when a `Write` reaches this runner on a turn that is not a Handoff. */
const NO_WRITE = "This turn writes no files: answer from what you read, and say what you would change.";
const HANDOFF_WRITE = "A Handoff writes one file only: its document, inside the temp directory.";

/** What one `Write` call may do, and where it lands when it may. */
export type WriteDecision = { behavior: "allow"; path: string } | { behavior: "deny"; message: string };

/**
 * Where a write would land, by its real path: a file that is already there is read as itself, so a
 * link out of the directory is not taken for a file inside it, and one about to be created as its
 * real directory plus its name. A path that is there but does not resolve — a link to a file that
 * does not exist, a link that leads in a circle — has no landing place to check, so it has none.
 */
const landing = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) return null;
    return join(realpathSync(dirname(resolve(path))), basename(path));
  }
};

/**
 * What one `Write` may do. A Handoff writes exactly one thing — the document the owner's
 * `/handoff` skill leaves in the temp directory — and nothing outside it: the real path decides, so
 * `..` and a link out are refused with everything else. A `Write` that reaches this callback on any
 * other turn is refused too; the writes auto mode's classifier decides never reach it.
 */
export function writeDecision(handoff: boolean, input: Record<string, unknown>): WriteDecision {
  if (!handoff) return { behavior: "deny", message: NO_WRITE };
  const path = input["file_path"];
  if (typeof path !== "string") return { behavior: "deny", message: HANDOFF_WRITE };
  let root: string;
  let full: string | null;
  try {
    root = realpathSync(tmpdir());
    full = landing(path);
  } catch {
    // The directory cannot be read: nothing can be checked, so nothing is allowed.
    return { behavior: "deny", message: HANDOFF_WRITE };
  }
  // The directory itself is not a document, so the document is strictly inside it.
  if (full === null || !full.startsWith(root + sep)) return { behavior: "deny", message: HANDOFF_WRITE };
  return { behavior: "allow", path };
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
    // The file the last approved write left, said on the next step of the stream: the callback is
    // called while this loop waits on the SDK, so it cannot yield from there itself.
    let written: string | null = null;
    for await (const message of query({
      prompt,
      options: {
        cwd: options.cwd,
        model: MODEL,
        effort: "high",
        permissionMode: "auto",
        settingSources: ["user", "project"],
        // A Handoff turn's document is a `Write` outside `cwd`, which auto mode's classifier would
        // decide itself: the ask rule is what puts it to `canUseTool`, and the other write tools
        // are shut rather than left to that classifier.
        ...(options.handoff === true
          ? { settings: HANDOFF_SETTINGS, disallowedTools: HANDOFF_DISALLOWED_TOOLS }
          : {}),
        ...(options.resume === undefined ? {} : { resume: options.resume }),
        canUseTool: async (toolName, input) => {
          if (toolName === WRITE) {
            const decision = writeDecision(options.handoff === true, input);
            if (decision.behavior === "deny") return { behavior: "deny", message: decision.message };
            written = decision.path;
            return { behavior: "allow", updatedInput: input };
          }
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
      if (written !== null) {
        yield { type: "wrote", path: written };
        written = null;
      }
      yield* eventsOf(message);
    }
    if (written !== null) yield { type: "wrote", path: written };
  },
};
