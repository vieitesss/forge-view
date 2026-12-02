# PROTOTYPE — M2 Thread + Handoff: how the docked Thread panel folds away

Throwaway. Branch `m2-prototype`, never merged. Nothing here starts an Agent Session, calls the
SDK or writes anything: every Thread on these pages is fake data in `src/web/prototype-m2.ts`, and
the browser half in `src/web/client/prototype-m2.ts` only types, folds and copies.

**The question:** what should a Thread look like on the Item page?

**Already decided:** one Thread per Item, continued (reopening the Item shows it and you keep
asking) · Handoff makes the agent write a `/handoff` document, and the site shows its path plus a
copyable `claude --resume <id>` command · it opens nothing · the Thread is a **panel docked at the
right of the Item** (variant B of the first round), not a tab and not a drawer.

**This round:** B won, and the collapsed B was too big. So B's expanded panel is now one panel and
the three variants are three ways of folding it away.

## Run it

```
bun run sandbox firestartr-pro/firestartr
```

It prints a private URL (`http://127.0.0.1:<port>`); the port changes per start. Then open a PR and
add `variant`:

| URL | What it shows |
| --- | --- |
| `/item/firestartr-pro/firestartr/255?variant=B1` | B1 — hairline rail: a ~28px strip on the right edge, Thread icon and status dot only; the Item takes the rest of the width |
| `/item/firestartr-pro/firestartr/255?variant=B2` | B2 — no rail at all: a small round button at the bottom right, above the switcher bar |
| `/item/firestartr-pro/firestartr/255?variant=B3` | B3 — no rail, no floating button: the toggle lives in the pinned item bar, beside the tabs |

Drop `?variant=` and the Item page is today's page, unchanged. An issue works the same way —
`/item/firestartr-pro/firestartr/901?variant=B1` (seeded in the sandbox store, for the issue shape,
which has no Diff tab).

## Folding it

- **One click** on the toggle folds or unfolds the panel, and so does **`\`**; the tooltip on the
  toggle names the keystroke. In all three, the expanded panel is the same panel: Thread head with
  the session chip and the Handoff button, the conversation (the only thing that scrolls), the
  composer under it. Fold it and the Item takes the width the panel frees.
- The fold is **remembered per variant in this browser only** (`localStorage`, prototype afterthought,
  no server state), so a reload keeps what you last chose. An Item with **no Thread yet** always
  starts folded: there is nothing to open onto.
- The toggle carries the Thread's **status dot** wherever it sits, so the folded panel still says
  what is happening without opening it:

| state (`?state=`) | dot |
| --- | --- |
| `empty` (default) | hollow — no Thread yet |
| `streaming` | animated, warn-coloured — running |
| `answer` | green — done |
| `question` | solid accent — waiting on you |
| `blocked` | red — blocked |
| `handoff` | green — done, Handoff written |
| `running` | animated, warn-coloured — running while you were away |

`?state=` is still the picker in the bottom bar, and each entry is a URL, so a state is shareable
and survives a reload. The bar also walks the variants (`‹` `›`, or ← →).

## The three folds

They disagree about where the affordance lives, not about colour:

- **B1 — hairline rail.** The panel never goes away: it becomes a 28px strip on the right edge with
  the Thread icon, the status dot, and a hairline where the panel's border was. The most "still
  there", the least reclaimed width.
- **B2 — floating button.** The panel goes away entirely; a round button in the bottom-right corner
  (clear of the switcher bar) is the only trace. The most reclaimed width, the least obvious.
- **B3 — bar toggle.** No rail, no floater: the toggle joins the pinned item bar beside the tabs, so
  the Thread is one of the Item's own controls. It is where the tabs are, so it is only as visible
  as they are.

## The fake Thread states

The same fake transcript is shown in all three variants, folded or not:

| State | What you see when it is open |
| --- | --- |
| `empty` (default) | the first-question prompt, composer ready |
| `streaming` | owner question, then the answer typed out on a fake timer |
| `answer` | a finished answer: markdown, a list, a code block |
| `question` | AskUserQuestion on the site: three option buttons, one answer |
| `blocked` | a refused action reported after the fact, with the resume command to copy |
| `handoff` | Handoff done: the document's path and the copyable command; it opens nothing |
| `running` | a Thread still running — leave the page, come back, it is still there |

## Judging it

- Which fold reads as "still there, still working" while staying out of the way — and is the dot
  enough to tell you it is waiting on you, or does a folded Thread need a word?
- B1 keeps a permanent 28px of the page; is that trade worth the constant reminder?
- B2's corner button sits near the switcher bar: does it read as a prototype control or as the app's?
- B3's toggle lives in the tab strip: is it findable there, and does it belong beside Overview /
  History / Diff?
- Folded, does any of them still make the Item read as "this has a Thread", or does the Thread
  disappear from the page's story?

Ask for combinations freely ("B1's rail with B3's toggle"); that is the answer this prototype is
after.
