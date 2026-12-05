# The Agent Panel updates in place, and the page never reloads for agent work

Every change in the Agent Panel used to reload the whole Item page: a sent message, a started command, a Thread moving between states, an Agent Session ending. Each reload threw away the page's scroll, selection and anything half-typed, and flashed the screen. On 2026-12-03 the owner decided that agent work updates only the Agent Panel and the Agent button. The server renders both from a route of their own, the same rendering the Item page uses, and the page swaps them in place. The server stays the only renderer of a Thread. A swap keeps the composer's text, cursor and focus, and the conversation's scroll.

## Consequences

- When a PR Body Update or Conflict Resolution changes the Item, the rest of the Item page stays stale on purpose until the owner reloads it: the body, the mergeable state and the checks. The run's turn in the Agent Panel says it finished. Do not add a reload to "fix" this. The owner cares about the agent while using it, not about the page refreshing under them.
- The reload when the server's Boot Id changes stays. A restarted server may serve a new `app.js`, which only a reload loads.
- A running turn's answer still appears only when the turn ends, but its Activity shows on each poll while it runs, as [ADR 0005](0005-agent-sessions-run-free-and-show-their-activity.md) records. No SSE or WebSocket: the existing poll carries it.
