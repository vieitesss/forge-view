# Agent Sessions run free under auto mode, and the Agent Panel shows their Activity

On 2026-12-05 the owner decided that a Thread may do anything the owner's own Claude Code session can do in the terminal: read, edit files, commit, push, and write to GitHub. This replaces the per-call confirmation of [ADR 0003](0003-thread-turns-confirm-every-change.md). What the owner needs is to see what the agent does, not to approve each call. Every Agent Session now runs under plain auto mode, as [ADR 0001](0001-agent-sdk-on-existing-claude-login-in-auto-mode.md) describes. A Thread turn passes no `ask` rule, gets every write tool, and its `canUseTool` keeps only the `AskUserQuestion` questions. The Agent Panel shows each Agent Session's Activity, live while the run goes and kept afterwards: the tool calls it made, the text it wrote between them, and the actions auto mode blocked. The Activity comes from the message stream the SDK already sends, not from a logging tool given to the agent. A logging tool shows only what the model chooses to report, costs tokens on every call, and can leave things out.

## Considered Options

- Keep ADR 0003's confirmations and add Activity: rejected, because one click per change was the cost the owner wanted gone.
- Give the agent an MCP tool to log its own progress: rejected for the reasons above. The SDK stream is complete by construction.

## Consequences

- Auto mode's classifier is the only gate on a Thread's changes. A Thread's prompt keeps one hard rule: never stash, reset or discard changes the agent did not make, because the agent shares the owner's clone. The owner's `CLAUDE.md` and skills, loaded through `settingSources`, decide branching and the rest.
- A running Agent Session can be stopped from the panel. Stopping aborts the run at once, keeps its Activity, and asks no confirmation. A stopped Thread resumes on its next turn.
- A Thread keeps its turns and their Activity until the owner sends `/new`, which deletes the Item's Thread from Forge View and starts an empty one. Claude Code's own session files stay, so the old session still resumes from the terminal. `/new` is refused while a turn runs or waits.
- A Handoff's `Write` is no longer limited to the temp directory. Its prompt still names that directory, and the Handoff line takes the document's path from the Activity.
- Activity lives in the Agent Session's server record, not only in the panel's HTML, so a later page listing every running Agent Session can read it.
- The read list in `canUseTool`, and its `caveman shrink --` wrapper handling, go away with the confirmations.
