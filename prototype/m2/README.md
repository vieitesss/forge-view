# PROTOTYPE — M2 Thread + Handoff: the Agent button is the Thread panel

Throwaway. Branch `m2-prototype`, never merged. Nothing here starts an Agent Session, calls the
SDK or writes anything: every Thread on this page is fake data in `src/web/prototype-m2.ts`, and
the browser half in `src/web/client/prototype-m2.ts` only types, folds, runs a fake command and
copies.

**The question:** what should a Thread look like on the Item page?

**Already decided:** one Thread per Item, continued (reopening the Item shows it and you keep
asking) · Handoff makes the agent write a `/handoff` document, and the site shows its path plus a
copyable `claude --resume <id>` command · it opens nothing · the Thread is a **panel docked at the
right of the Item**, not a tab and not a drawer.

**This round:** the `<icon> Agent` button is the panel. While the panel is shut it sits at the end
of the title line; open, it *is* the panel's header — same ✦ icon, same `Agent` word, no pressed
box — and clicking it there shuts the panel and gives the title line its button back. Open, the
panel is a full-height column of its own at the page's right edge, beside the header rather than
below it, and the old quick-action pills are gone: the verbs are slash commands typed into the
composer.

## Run it

```
bun run sandbox firestartr-pro/firestartr
```

It prints a private URL (`http://127.0.0.1:<port>`); the port changes per start. Then open a PR or
an issue and add `variant=agent`:

| URL | What it shows |
| --- | --- |
| `/item/firestartr-pro/firestartr/255?variant=agent` | PR #255 — the owner's own open PR: `update-pr-body` and, once the Thread has a message, `handoff` |
| `/item/firestartr-pro/firestartr/255?variant=agent&state=answer` | the same Item with a finished answer, so the panel arrives open |
| `/item/firestartr-pro/firestartr/901?variant=agent&state=answer` | issue 901 (seeded in the sandbox store) — an open issue: `implement` and `handoff`, and no Diff tab |

Drop `?variant=` and the Item page is today's page, unchanged. A conflicting PR of your own adds
`resolve-conflicts`; #255 does not conflict, so it does not offer it.

## The one control

- The **`✦ Agent` button** is the only toggle. While the panel is shut it closes the title line;
  while the panel is open it is the panel's header, in place of the old `THREAD` label. Both are
  the same button, rendered in both places, so the fold alone decides where it sits — and it never
  wears a border or a pressed background.
- **⌘⇧K** (Ctrl+Shift+K off macOS) opens and closes it from anywhere, **a text field included**:
  a chord types nothing, so the browser's fields do not swallow it. `\` still folds the panel too,
  but only outside text fields, where it would otherwise type. The chord is in the button's
  tooltip; opening the panel puts the caret in the composer.
- The button carries the Thread's **status dot**, so a shut panel still says what is happening:
  none while the Thread is idle (no Thread yet, or a finished one), animated warn while it runs,
  accent when it waits on you, red when it is blocked.
- The fold is **remembered in this browser only** (`localStorage`, prototype afterthought, no
  server state), so a reload keeps what you last chose. An Item with **no Thread yet** always
  starts shut: there is nothing to open onto.

## The panel's frame

- It is a **column of its own at the page's right edge**: its top is the top of the viewport,
  beside the Item's header rather than under it, and it is exactly as tall as the viewport
  (`100dvh`). Nothing about the header — its height, its pinned compact line — is measured into the
  panel's height, so there is no offset left to get wrong.
- The Item's header, its pinned bar and its body stay in the left column, which gives the panel the
  width it takes; the header still pins and still compacts inside that column. Shut, the Item has
  the page's full width back.
- The **conversation is the one thing that scrolls inside the panel**; the panel itself never
  moves, its head stays at its top, and the composer — hint line and **Ask** button included — is
  always on screen at its foot, at any scroll position and any window height. An empty Thread
  fills the panel the same way.
- The floating prototype bar at the bottom of the page **does not cover the composer**: while the
  panel is open the bar sits over the Item's column, centered there.

The floating bar is the prototype's own: `?state=` picks the fake Thread state, each entry a URL,
so a state is shareable and survives a reload.

## Reading a Thread at a glance

- **Your messages have their own background**: a tinted block (the agent accent mixed into the
  page background, so it follows light and dark from the same tokens).
- **Agent messages are plain prose** at 16px/1.5 — markdown, lists and code, no bubble.

## The commands

No pills any more. A verb is a **slash command typed into the composer**, and the one line under
the composer names the ones this Item offers — `Ask anything, or type /update-pr-body.` The empty
state says the same thing before there is a Thread to read.

| Command | Offered when | Its fake run |
| --- | --- | --- |
| `/update-pr-body` | the owner's own open PR | running → done |
| `/resolve-conflicts` | that PR conflicts with its base | running → blocked, with the resume command |
| `/implement` | an open issue whose directory to open in exists | running → done |
| `/handoff` | the Thread has at least one message | running → done, with the document path and the copyable `claude --resume <id>` |

- A sent command lands as your message, then its run lands under it as one status line — running
  first, then done or blocked — so the panel shows a run the way a real Thread would.
- **There is no confirm step.** Typing the command is the confirmation; the old "say what it will
  do, then Run" step did not fit a single line you already committed to by sending it.
- An unknown command, or one this Item does not offer, answers with one short line naming the
  commands that are there.
- **Nothing is real:** no POST, no route, no SDK; the status is the command's own dataset.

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

- Open, the ✦ Agent button is the panel's title: does it read as the Thread's header, or does a
  panel want its own word (`THREAD`) back?
- Closing it means clicking that header. Is that discoverable, or does the panel want a ✕ as well?
- Is ⌘⇧K the chord you would reach for, and does the tooltip say enough?
- Are slash commands the right shape for the verbs — and does the one line under the composer name
  enough of them, or does the Thread want a command list to open?
- Once a command has run, is its status line enough of a record, or does it want to become a chip
  that stays?

Ask for combinations freely ("the button says Thread, the panel keeps a close ✕"); that is the
answer this prototype is after.
