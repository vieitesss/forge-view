# PROTOTYPE — M2 Thread + Handoff: the Agent button opens the Thread

Throwaway. Branch `m2-prototype`, never merged. Nothing here starts an Agent Session, calls the
SDK or writes anything: every Thread on this page is fake data in `src/web/prototype-m2.ts`, and
the browser half in `src/web/client/prototype-m2.ts` only types, folds, runs a fake action and
copies.

**The question:** what should a Thread look like on the Item page?

**Already decided:** one Thread per Item, continued (reopening the Item shows it and you keep
asking) · Handoff makes the agent write a `/handoff` document, and the site shows its path plus a
copyable `claude --resume <id>` command · it opens nothing · the Thread is a **panel docked at the
right of the Item**, not a tab and not a drawer.

**This round:** the `<icon> Agent` button the title line already had *is* the panel. Clicking it
(or `\`) opens and closes the Thread; its dropdown menu and its session chip are gone, and
everything they offered now lives inside the panel.

## Run it

```
bun run sandbox firestartr-pro/firestartr
```

It prints a private URL (`http://127.0.0.1:<port>`); the port changes per start. Then open a PR or
an issue and add `variant=agent`:

| URL | What it shows |
| --- | --- |
| `/item/firestartr-pro/firestartr/255?variant=agent` | PR #255 — the owner's own open PR: **Update PR body** and, once the Thread has a message, **Handoff** |
| `/item/firestartr-pro/firestartr/255?variant=agent&state=answer` | the same Item with a finished answer, so the panel arrives open |
| `/item/firestartr-pro/firestartr/901?variant=agent&state=answer` | issue 901 (seeded in the sandbox store) — an open issue: **Implement** and **Handoff**, and no Diff tab |

Drop `?variant=` and the Item page is today's page, unchanged. A conflicting PR of your own adds
**Resolve conflicts** beside **Update PR body**; #255 does not conflict, so it does not show it.

## The one control

- The **`✦ Agent` button in the title line** is the only toggle: one click, or **`\`**, opens or
  closes the panel, and it reads as pressed while the panel is open. Its tooltip names the
  keystroke. There is no rail, no floating button and nothing in the item bar.
- The button carries the Thread's **status dot**, so a closed panel still says what is happening:
  hollow with no Thread yet, animated warn while running, accent when it waits on you, red when
  blocked, green when done.
- The fold is **remembered in this browser only** (`localStorage`, prototype afterthought, no
  server state), so a reload keeps what you last chose. An Item with **no Thread yet** always
  starts closed: there is nothing to open onto.
- The expanded panel: a `Thread` head, the quick actions under it, the conversation (the only
  thing that scrolls), the composer at the foot. The status words stay on the Agent button's dot,
  which is still on screen while the panel is open.

The floating bar at the bottom is the prototype's own: `?state=` picks the fake Thread state, each
entry a URL, so a state is shareable and survives a reload.

## Reading a Thread at a glance

- **Your messages have their own background**: a tinted block (the agent accent mixed into the
  page background, so it follows light and dark from the same tokens).
- **Agent messages are plain prose** at 16px/1.5 — markdown, lists and code, no bubble.

## The quick actions

Under the panel's header, one pill per verb the Item allows, each opening a confirm step that says
what it will do before anything runs (the same confirm pattern the real Agent menu uses):

| Action | Offered when | Its fake run |
| --- | --- | --- |
| Update PR body | the owner's own open PR | running → done |
| Resolve conflicts | that PR conflicts with its base | running → blocked, with the resume command |
| Implement | an open issue whose directory to open in exists | running → done |
| Handoff | the Thread has at least one message | running → done, with the document path and the copyable `claude --resume <id>` |

Each run lands in the conversation as one status line — running first, then done or blocked — so
the panel shows a run the way a real Thread would. **Nothing is real:** no POST, no route, no SDK;
the status is the button's own dataset.

## The fake Thread states

| State (`?state=`) | What you see when it is open |
| --- | --- |
| `empty` (default) | the first-question prompt, composer ready, no Handoff yet |
| `streaming` | owner question, then the answer typed out on a fake timer |
| `answer` | a finished answer: markdown, a list, a code block |
| `question` | AskUserQuestion on the site: three option buttons, one answer |
| `blocked` | a refused action reported after the fact, with the resume command to copy |
| `handoff` | Handoff done: the document's path and the copyable command; it opens nothing |
| `running` | a Thread still running — leave the page, come back, it is still there |

The dot maps `empty→none`, `streaming→running`, `answer→done`, `question→waiting`,
`blocked→blocked`, `handoff→done`, `running→running`.

## Judging it

- Does the existing `✦ Agent` button read as "this page has a Thread" — and is the dot enough to
  tell you it is waiting on you while the panel is closed, or does a closed Thread need a word?
- Pressed/unpressed is the only signal that the panel is open; is that enough, or does the button
  need to say "Thread" rather than "Agent"?
- Are your messages and the agent's tellable apart at a glance, without reading who said what?
- Four pills is a lot to put at the top of a panel: do they crowd the conversation, and should the
  ones that do not apply to this Item be shown greyed instead of hidden?
- Once an action has run, is its status line enough of a record, or does it want to become a chip
  that stays?

Ask for combinations freely ("the button says Thread, the panel keeps the pills"); that is the
answer this prototype is after.
