// The seam between an Agent Session and the Claude Agent SDK (docs/adr/0001): one prompt in,
// the run's events out. The registry and its tests only know these events, so the SDK's
// message shapes stay on this side and a test runner can stand in for the real one.

import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";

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
   * no one to ask, so `AskUserQuestion` is refused, as a one-shot run does. A run given it is a
   * Thread turn, so every changing tool call is put to the same owner the same way.
   */
  ask?: (questions: AgentQuestion[]) => Promise<AgentAnswers>;
  /**
   * The turn is a Handoff: it may write the one document its skill leaves in the temp directory,
   * and nothing else. Every other turn is offered no write tool at all, so its only change is one
   * the owner allows in the panel.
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

/** The write tools no Thread turn is offered: its only change is one the owner allows in the panel. */
const EDIT_TOOLS = ["Edit", "MultiEdit", "NotebookEdit"];

/**
 * A Thread turn changes nothing without the owner: the ask rule puts every tool call — a read, a
 * Bash command, a write, a subagent's own tools, an MCP server's — to `canUseTool`, which decides
 * it. The write tools are shut on top of that, so the model is never offered one; only the Agent
 * Session's own runs (`/update-pr-body`, `/resolve-conflicts`) pass no `ask`, and auto mode decides
 * them as it always has.
 */
const THREAD_SETTINGS = { permissions: { ask: ["*"] } };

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
 * The one directory a Handoff's document may land in: the OS temp directory, by its real path, so a
 * link inside it leads nowhere else. The prompt names it and `writeDecision` allows nothing outside
 * it, both from here, so what the run is told and what it may do cannot disagree.
 */
export function handoffDirectory(): string {
  return realpathSync(tmpdir());
}

/**
 * What one `Write` may do. A Handoff writes exactly one thing — the document the owner's
 * `/handoff` skill leaves in the temp directory — and nothing outside it: the real path decides, so
 * `..` and a link out are refused with everything else. A `Write` that reaches this callback on any
 * other turn is refused too, though only a Handoff turn is offered the tool at all.
 */
export function writeDecision(handoff: boolean, input: Record<string, unknown>): WriteDecision {
  if (!handoff) return { behavior: "deny", message: NO_WRITE };
  const path = input["file_path"];
  if (typeof path !== "string") return { behavior: "deny", message: HANDOFF_WRITE };
  let root: string;
  let full: string | null;
  try {
    root = handoffDirectory();
    full = landing(path);
  } catch {
    // The directory cannot be read: nothing can be checked, so nothing is allowed.
    return { behavior: "deny", message: HANDOFF_WRITE };
  }
  // The directory itself is not a document, so the document is strictly inside it.
  if (full === null || !full.startsWith(root + sep)) return { behavior: "deny", message: HANDOFF_WRITE };
  return { behavior: "allow", path };
}

/** The tool whose command may read or change something. */
const BASH = "Bash";

/**
 * The one wrapper the owner's `PreToolUse` hook puts in front of a command before this runner sees
 * it, e.g. `'<path>/caveman' shrink -- git status --porcelain`. Only the two forms a hook writes are
 * stripped: a single-quoted path with no quote inside, where bash expands nothing, and an unquoted
 * path of characters that carry no meaning to the shell. Any other prefix stays in the command, so
 * the checks below see whatever it smuggled in.
 */
const CAVEMAN_WRAPPER = /^(?:'[^']*\/caveman'|[A-Za-z0-9_./~+-]+\/caveman)\s+shrink\s+--\s+/;

/**
 * `git`'s reads: the subcommands that write nothing, and `fetch`, which adds remote-tracking refs
 * and tags, never moves a local branch, and trusts the repo's config as every git read does.
 */
const GIT_READS = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "fetch"]);

/**
 * The only flags a `fetch` may carry: they choose what to fetch and change nothing else. Git accepts
 * an abbreviated long option, so an allow-list is the only way to refuse `--upload-pa` as
 * `--upload-pack`.
 */
const FETCH_FLAGS = new Set(["-q", "--quiet", "-v", "--verbose", "-p", "--prune", "--all", "--tags", "--no-tags"]);

/** `gh`'s reads: a resource and the subcommands of it that change nothing. */
const GH_READS = new Map<string, Set<string>>([
  ["pr", new Set(["view", "list", "diff", "checks"])],
  ["issue", new Set(["view", "list"])],
  ["repo", new Set(["view"])],
  ["run", new Set(["view", "list"])],
]);

/**
 * The single-word programs whose plain use reads. `echo` only prints its arguments; a redirect after
 * it is refused as after any other read, so nothing is written.
 */
const PLAIN_READS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "pwd", "echo"]);

/** The redirects a read may carry: they duplicate or discard a stream and write no file. */
const REDIRECTS = ["2>&1", "2>/dev/null", ">/dev/null"];

/**
 * Whether the token that begins at `at` ends there: what follows a redirect must be a separator, a
 * space, or nothing at all, because anything else makes the redirect a word the shell writes to.
 */
const endsToken = (text: string, at: number): boolean => {
  const next = text[at];
  return next === undefined || next === " " || next === "\t" || next === "&" || next === "|" || next === ";";
};

/** The characters a command may not carry: they substitute, group, or run in the background. */
const REFUSED = "<>&$`()\\{}";

/** The characters that expand to file names wherever the shell sees them unquoted. */
const GLOBS = "*?[";

/** Whether `tail` is asked to wait for more lines: `--follow*`, or a short cluster carrying `f`/`F`. */
function isFollowFlag(arg: string): boolean {
  return arg.startsWith("--follow") || (arg.startsWith("-") && !arg.startsWith("--") && /[fF]/.test(arg));
}

/** Whether `gh` is asked to open a browser: `--web`/`--watch`, or a short cluster carrying `w`. */
function isWebFlag(arg: string): boolean {
  if (arg.startsWith("--")) return arg.startsWith("--web") || arg.startsWith("--watch");
  return arg.startsWith("-") && arg.includes("w");
}

/**
 * A command's segments, each the tokens the shell would hand to a program, or null when the command
 * carries anything this check cannot read: an operator other than `&&`, `||`, `;` and `|`, a
 * redirect other than the ones that write nothing, a substitution, an unquoted glob, a quote that
 * does not close where it started, or a segment with no command in it. Single-quoted text is
 * literal, so nothing inside it is read; double quotes only save a character from the shell, so a
 * `$`, a backtick or a `\` inside them still does what it does.
 */
const segmentsOf = (rest: string): string[][] | null => {
  if (/[\n\r]/.test(rest)) return null;
  const segments: string[][] = [];
  let tokens: string[] = [];
  let token = "";
  let started = false;

  const endToken = () => {
    if (started) tokens.push(token);
    token = "";
    started = false;
  };
  const endSegment = () => {
    endToken();
    const segment = tokens;
    tokens = [];
    return segment;
  };

  for (let i = 0; i < rest.length; ) {
    const char = rest[i] ?? "";
    if (char === " " || char === "\t") {
      endToken();
      i += 1;
      continue;
    }
    // A chain, a pipe or a `;` ends the segment and the next one starts a new command.
    const pair = rest.slice(i, i + 2);
    const separator = pair === "&&" || pair === "||" ? pair : char === "|" || char === ";" ? char : "";
    if (separator !== "") {
      const segment = endSegment();
      if (segment.length === 0) return null;
      segments.push(segment);
      i += separator.length;
      continue;
    }
    // A redirect is read where a token begins, so `2>&1` stays the one token the shell makes of it.
    // A word glued to it — `>/dev/null.txt`, `2>&1x` — is a file name, so it is no redirect here.
    const redirect = started
      ? undefined
      : REDIRECTS.find((candidate) => rest.startsWith(candidate, i) && endsToken(rest, i + candidate.length));
    if (redirect !== undefined) {
      tokens.push(redirect);
      i += redirect.length;
      continue;
    }
    if (char === "'" || char === '"') {
      const close = rest.indexOf(char, i + 1);
      if (close < 0) return null;
      const quoted = rest.slice(i + 1, close);
      if (char === '"' && /[$`\\]/.test(quoted)) return null;
      token += quoted;
      started = true;
      i = close + 1;
      continue;
    }
    if (REFUSED.includes(char) || GLOBS.includes(char)) return null;
    token += char;
    started = true;
    i += 1;
  }

  const last = endSegment();
  if (last.length === 0) return null;
  segments.push(last);
  return segments;
};

/**
 * Whether one segment of a command — a program and the arguments the shell split out — only reads.
 * `--output` and `--pre` name a file to write or a program to run, so no read carries one.
 */
function isReadSegment([lead, ...args]: string[]): boolean {
  if (args.some((arg) => arg.startsWith("--output") || arg.startsWith("--pre"))) return false;
  // `cd` changes the directory the rest of the chain runs in, and reads nothing itself.
  if (lead === "cd") return args.length <= 1;
  // A flag that follows forever, opens a browser or runs a program makes a read of the command.
  if (lead === "tail" && args.some(isFollowFlag)) return false;
  if (lead === "gh") {
    if (args.some(isWebFlag)) return false;
    const subcommands = GH_READS.get(args[0] ?? "");
    return subcommands !== undefined && subcommands.has(args[1] ?? "");
  }
  if (lead === "git") {
    if (args.some((arg) => arg === "--ext-diff" || arg === "--textconv")) return false;
    const subcommand = args[0];
    if (subcommand === undefined || !GIT_READS.has(subcommand)) return false;
    // `fetch` adds remote-tracking refs and tags and never a local branch, and it trusts the repo's
    // config like every git read: a flag it is given must be one of the few that change nothing
    // more, and a refspec with a `:` writes a local ref, so neither passes.
    if (subcommand !== "fetch") return true;
    return args.slice(1).every((arg) => (arg.startsWith("-") ? FETCH_FLAGS.has(arg) : !arg.includes(":")));
  }
  return lead !== undefined && PLAIN_READS.has(lead);
}

/**
 * Whether a Bash command only reads, so a Thread turn runs it without asking the owner and asks
 * about every other one. The command is the one the callback is given, which the owner's hook may
 * have rewritten, so one wrapper is stripped first. What is left is split into the segments the
 * shell would run — a chain of reads is a read — and every segment must read: one from the lists
 * above, with no character the shell expands or hides a flag behind and no argument that writes a
 * file, runs a program or waits forever. A refused read only costs the owner one click, so anything
 * doubtful is refused.
 */
export function isReadCommand(command: string): boolean {
  const segments = segmentsOf(command.replace(CAVEMAN_WRAPPER, ""));
  return segments !== null && segments.every(isReadSegment);
}

/** The tool whose question only a host can answer; a run with no host is refused it. */
const ASK_USER_QUESTION = "AskUserQuestion";

/** The confirmation a Thread turn puts to the owner, worded as the question it already shows. */
const CONFIRM_HEADER = "Allow?";
const ALLOW = "Allow";
const DENY = "Deny";

/** What the model is told when a changing call did not run, so it can carry on without one. */
const OWNER_DENIED = "The owner denied this; it did not run. Say what you would have done instead.";
const CONFIRMATION_OPEN = "Another confirmation is open: ask again after the owner has answered it.";

/** The tools that only read, so a Thread turn runs them without asking the owner. */
const READ_TOOLS = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "NotebookRead",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "ToolSearch",
  "Skill",
  "Agent",
  "Task",
]);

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
 * Puts one changing tool call to the owner as the question the Thread already shows, and reads the
 * answer back: `Allow` runs the call, and a `Deny` or no answer at all refuses it. threads.ts answers
 * a second question, from a tool the model ran in parallel, with nothing — so an answer that names no
 * choice is refused rather than left waiting on an owner who never saw the question.
 */
const confirmation = async (
  ask: NonNullable<AgentRunOptions["ask"]>,
  toolName: string,
  input: Record<string, unknown>,
): Promise<
  { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }
> => {
  // A Bash confirmation shows the command itself, as the callback was given it; any other tool shows
  // its name and input, so the owner sees what it would do before allowing it.
  const command = input["command"];
  const question =
    toolName === BASH && typeof command === "string" ? command : `${toolName} ${JSON.stringify(input)}`;
  const answers = await ask([
    { header: CONFIRM_HEADER, question, multiSelect: false, options: [{ label: ALLOW }, { label: DENY }] },
  ]);
  const answer = answers[question];
  if (answer === undefined) return { behavior: "deny", message: CONFIRMATION_OPEN };
  if (answer !== ALLOW) return { behavior: "deny", message: OWNER_DENIED };
  return { behavior: "allow", updatedInput: input };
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
        // A Thread turn's tools all reach `canUseTool` through the ask rule, and a Handoff turn's
        // document is a `Write` it approves there; every other turn keeps auto mode's decision.
        ...(options.ask === undefined
          ? {}
          : {
              settings: THREAD_SETTINGS,
              disallowedTools: options.handoff === true ? EDIT_TOOLS : [...EDIT_TOOLS, WRITE],
            }),
        ...(options.resume === undefined ? {} : { resume: options.resume }),
        canUseTool: async (toolName, input) => {
          const ask = options.ask;
          if (toolName === ASK_USER_QUESTION) {
            const questions = questionsOf(input);
            if (ask === undefined || questions.length === 0) {
              return { behavior: "deny", message: ASK_USER_QUESTION_DENIED };
            }
            // The answers ride back on the call's input, and the run carries on with them.
            const answers = await ask(questions);
            return { behavior: "allow", updatedInput: { ...input, answers } };
          }
          if (toolName === WRITE) {
            const decision = writeDecision(options.handoff === true, input);
            if (decision.behavior === "deny") return { behavior: "deny", message: decision.message };
            written = decision.path;
            return { behavior: "allow", updatedInput: input };
          }
          // A run with no one to ask is an Agent Session's own, and auto mode decides it as it always
          // has; a Thread turn reads freely and has every other call confirmed by the owner.
          if (ask === undefined) return { behavior: "allow", updatedInput: input };
          if (READ_TOOLS.has(toolName)) return { behavior: "allow", updatedInput: input };
          const command = input["command"];
          if (toolName === BASH && typeof command === "string" && isReadCommand(command)) {
            return { behavior: "allow", updatedInput: input };
          }
          return confirmation(ask, toolName, input);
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
