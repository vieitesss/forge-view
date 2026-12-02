# Agent Sessions run on the Claude Agent SDK with the owner's existing Claude login, in auto mode

Forge View drives every Agent Session from its server through the Claude Agent SDK, using the owner's existing local Claude Code login instead of an API key, with `claude-sonnet-5-5` at high effort and the `auto` permission mode. The SDK docs steer apps toward `ANTHROPIC_API_KEY`, but Forge View is a single-user tool on the owner's own machine, and the owner chose their existing login on purpose. Auto mode replaces a hand-written allow-list. Two safeguards stay in place. First, the agent is told never to switch branches, reset, stash or discard changes in a clone; it reads other branches through refs after fetching. Second, the website shows every question the agent asks through `AskUserQuestion` and waits for the owner's answer. Actions auto mode blocks never reach the SDK's `canUseTool` callback, so the website reports each blocked action after the fact and does not ask for approval.

Every Agent Session uses Claude Code's normal on-disk session storage so the owner can resume it from the terminal as a normal Claude Code session with `claude --resume <session id>`. The website shows each Agent Session's id or a copyable resume command so the owner can take over anything the website could not approve. Agent Sessions also load the owner's user and project settings through the SDK's `settingSources: ["user", "project"]` option, so they run with the owner's normal skills, rules and `CLAUDE.md`. The agent works in the owner's existing local clone or a worktree of it, and never commits or pushes.

## Consequences

- If personal use of the existing login stops working with the SDK, switch to an API key. That changes billing, not the design.
- Auto mode's classifier is not a guarantee. The never-touch-the-working-tree instruction is what protects the owner's uncommitted work.
- A blocked action cannot be approved in the website. When one stops the agent, the owner resumes the Agent Session in the terminal to take over.
- Inherited user and project settings mean the owner's local skills, rules and `CLAUDE.md` shape every Agent Session's behaviour.
