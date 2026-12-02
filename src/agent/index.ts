// The Agent Session layer: one prompt through the Claude Agent SDK (docs/adr/0001), and the
// in-memory record of what each run did. No route and no UI: part 2 reads this layer.

export {
  createAgentSessions,
  type AgentSession,
  type AgentSessionKind,
  type AgentSessionState,
  type AgentSessions,
  type AgentSessionsDeps,
  type StartAgentSession,
} from "./sessions.ts";
export { sdkRunner, type AgentEvent, type AgentRunner, type AgentRunOptions, type DeniedAction } from "./runner.ts";
export {
  buildPrBodyPrompt,
  buildResolveConflictsPrompt,
  isLegalBranchName,
  type PrBodyPromptInput,
  type ResolveConflictsPromptInput,
} from "./prompt.ts";
