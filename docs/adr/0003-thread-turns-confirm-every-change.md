---
status: superseded by ADR-0005
---

# Thread turns confirm every change in the panel

Superseded on 2026-12-05 by [ADR 0005](0005-agent-sessions-run-free-and-show-their-activity.md): Thread turns run free under auto mode and the panel shows their Activity.

Under [ADR 0001](0001-agent-sdk-on-existing-claude-login-in-auto-mode.md), auto mode's classifier decided Thread writes unseen, and the website only reported actions that auto mode blocked. On 2026-12-03, the owner decided to approve every change on a Thread turn. A Thread turn may do anything except implement and never edits code. Reads run freely, while any change through git, GitHub, files in the shell, or another tool runs only after the owner allows it in the panel. Each Thread turn passes `settings: { permissions: { ask: ["*"] } }` to the SDK, which routes every tool call to `canUseTool` under auto mode. The owner's own allow rules do not skip this check, and a subagent's calls reach `canUseTool` too. The runner removes `Edit`, `MultiEdit`, and `NotebookEdit` from every Thread turn, and removes `Write` outside a Handoff turn. Inside `canUseTool`, read tools pass, and a `Bash` command passes only if it matches a strict read list with no shell syntax, quotes, or globs. A Handoff turn writes its one document to the temp directory without asking, while its other calls follow the same confirmation rule. Every other call opens a confirmation in the panel styled like a question, with the exact command or tool call, Allow and Deny choices, and the Thread marked "waiting". Denying a call, or opening a second confirmation in parallel, refuses the call and tells the model so. The Agent Session's own runs, PR Body Update and Conflict Resolution, pass no `ask` rule and stay under auto mode as ADR 0001 describes.

## Consequences

- The read list errs toward asking. A safe `Bash` read that uses shell syntax, quotes, globs, or an unlisted command triggers a confirmation prompt because a refused read costs the owner one click, while a permissive list can let a change run unapproved.
- The runner matches the command that `canUseTool` receives, after the owner's `PreToolUse` hooks run. It strips the known `caveman shrink --` wrapper before checking the read list, and any other hook wrapper falls through to confirmation.
- Only one confirmation can wait at a time. When the model issues a second changing call in parallel, the runner refuses it and tells the model to ask again after the first confirmation is answered.
- PR Body Update and Conflict Resolution runs keep auto mode without interactive confirmations, so their behavior does not change.
