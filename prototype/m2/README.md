# PROTOTYPE — M2 Thread + Handoff: what a Thread looks like on the Item page

Throwaway. Branch `m2-prototype`, never merged. Nothing here starts an Agent Session, calls the
SDK or writes anything: every Thread on these pages is fake data in
`src/web/prototype-m2.ts`, and the browser half in `src/web/client/prototype-m2.ts` only types,
folds and copies.

**The question:** what should a Thread look like on the Item page?

**The owner's decisions, already made:** one Thread per Item, continued (reopening the Item shows
it and you keep asking) · Handoff makes the agent write a `/handoff` document, and the site shows
its path plus a copyable `claude --resume <id>` command · it opens nothing.

## Run it

```
bun run sandbox firestartr-pro/firestartr
```

It prints a private URL (`http://127.0.0.1:<port>`); the port changes per start. Then open a PR or
an issue and add `variant`:

| URL | What it shows |
| --- | --- |
| `/item/firestartr-pro/firestartr/255?variant=A` | A — Thread as a fourth tab |
| `/item/firestartr-pro/firestartr/255?variant=B` | B — Thread docked beside the Item |
| `/item/firestartr-pro/firestartr/255?variant=C` | C — composer pinned, conversation a drawer |

Drop `?variant=` and the Item page is today's page, unchanged. An issue works the same way —
`/item/firestartr-pro/firestartr/<issue>?variant=A`, and it has no Diff tab. If GitHub cannot be
reached, the sandbox store also holds a seeded issue at
`/item/firestartr-pro/firestartr/901?variant=A` for judging the issue shape.

## The three variants

They disagree about structure, not colour:

- **A — fourth tab.** `Overview · History · Diff · Thread`. The conversation takes the content
  column full width and the composer sticks to the bottom of the window. The Agent menu's session
  chip and the Handoff button sit at the top of the Thread pane; the tab is the only entry point.
- **B — docked panel.** The Item keeps its column and stays readable (the shell widens to
  1180px); the Thread is a sticky panel at its right, collapsible to a rail. Only the conversation
  scrolls inside it, so the Item beside it never moves. Chip and Handoff sit in the panel's head.
- **C — pinned composer + drawer.** A composer bar is fixed to the bottom of the window with the
  chip and the Handoff button in the bar's toolbar; the conversation opens as a drawer over the
  Item. Only the drawer scrolls, and its height is measured from the bar.

## The fake Thread states

The floating bar at the bottom cycles variants (`‹` `›`, or the ← → keys) and states (the
`state` picker). The same fake transcript is shown in all three variants:

| State | What you see |
| --- | --- |
| `empty` (default) | the first-question prompt, composer ready |
| `streaming` | owner question, then the answer typed out on a fake timer |
| `answer` | a finished answer: markdown, a list, a code block |
| `question` | AskUserQuestion on the site: three option buttons, one answer |
| `blocked` | a refused action reported after the fact, with the resume command to copy |
| `handoff` | Handoff done: the document's path and the copyable command; it opens nothing |
| `running` | a Thread still running — leave the page, come back, it is still there |

`?state=` sets one from the URL, so a state is shareable and survives a reload; that is also how
"navigate away and back" is judged: the running Thread is a URL.

## Judging it

- Does the Item stay readable while you ask? (B and C promise it; A hides it behind the tab.)
- Is one Thread per Item obvious, or does a tab make it read as a separate surface?
- Where should the Agent menu's session chip and the Handoff button live — page header (today), the
  Thread's own head (A), the panel (B), or the composer bar (C)?
- Does the Handoff card say the whole story: document path, command, and that it opens nothing?

Ask for combinations freely ("B's dock with C's pinned composer"); that is the answer this
prototype is after.
