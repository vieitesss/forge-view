# Agent Sessions run on the Claude Agent SDK with the owner's existing Claude login, in auto mode

Forge View drives every Agent Session from its server through the Claude Agent SDK, using the owner's existing local Claude Code login instead of an API key, with `claude-sonnet-5-5` at high effort and the `auto` permission mode. The SDK docs steer apps toward `ANTHROPIC_API_KEY`, but Forge View is a single-user tool on the owner's own machine, and the owner chose their existing login on purpose. Auto mode replaces a hand-written allow-list. Two safeguards stay in place. First, the agent is told never to switch branches, reset, stash or discard changes in a clone; it reads other branches through refs after fetching. Second, every action auto mode blocks, and every question the agent asks, is shown in the website, which waits for the owner's answer.

## Consequences

- If personal use of the existing login stops working with the SDK, switch to an API key. That changes billing, not the design.
- Auto mode's classifier is not a guarantee. The never-touch-the-working-tree instruction is what protects the owner's uncommitted work.
