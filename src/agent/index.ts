// The Agent Session layer: one prompt through the Claude Agent SDK (docs/adr/0001), and the
// record of what each run did, kept in the store and in memory. No route and no UI: part 2
// reads this layer.

export {
  createAgentSessions,
  type AgentSession,
  type AgentSessionKind,
  type AgentSessionState,
  type AgentSessions,
  type AgentSessionsDeps,
  type DismissAgentSession,
  type StartAgentSession,
} from "./sessions.ts";
export { STOPPED_BY_OWNER, type StopRun } from "./lifecycle.ts";
export {
  sdkRunner,
  type ActivityAction,
  type ActivityEdit,
  type ActivityEntry,
  type ActivityText,
  type ActivityTool,
  type AgentEvent,
  type AgentRunner,
  type AgentRunOptions,
  type DeniedAction,
} from "./runner.ts";
export type { AgentAnswers, AgentQuestion, AgentQuestionOption } from "./runner.ts";
export {
  createThreads,
  type AnswerThread,
  type PostThread,
  type PostThreadMessage,
  type ResetThread,
  type StartHandoff,
  type Thread,
  type ThreadHandoff,
  type ThreadMessage,
  type Threads,
  type ThreadsDeps,
  type ThreadState,
} from "./threads.ts";
export {
  buildPrBodyPrompt,
  buildResolveConflictsPrompt,
  buildThreadPrompt,
  isLegalBranchName,
  type PrBodyPromptInput,
  type ResolveConflictsPromptInput,
  type ThreadPromptInput,
} from "./prompt.ts";
