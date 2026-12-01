# Review overlay (prototype tooling)

A throwaway review overlay shared by the Forge View prototypes. The owner turns review mode on,
drags a rectangle over anything, comments on it, adds general comments about the whole
prototype, then sends everything at once to the Manager agent.

Self-contained: no dependencies, no framework, TypeScript + Bun only. It lives outside the
prototypes so later prototypes reuse it unchanged.

```
prototype/feedback/
  overlay.ts   browser half: review switch, comment-count pill, drag-to-comment, movable panel,
               page comments, screen capture
  server.ts    server half: buildOverlay() and sendFeedback() (POST /api/feedback/send)
  types.ts     payload shared by both halves (type-only)
```

## Wire it into a prototype

Three lines on the server plus one script tag in the page shell:

```ts
// server.ts
import { buildOverlay, sendFeedback } from "../feedback/server.ts";

// where the page bundles are built
assets.set("feedback.js", await buildOverlay());

// Bun.serve routes
"/api/feedback/send": (req) => sendFeedback(req),
```

```html
<script type="module" src="/assets/feedback.js"></script>
```

Add `"../feedback/**/*.ts"` to the prototype's `tsconfig.json` `include` so it is typechecked
with the rest of the prototype.

## Run

```sh
FEEDBACK_DIR=/tmp/forge-feedback FEEDBACK_TO=recado://local/<manager-id> bun prototype/m1/server.ts
```

- `FEEDBACK_DIR` — folder that receives one `feedback-<ISO timestamp>/` folder per send.
- `FEEDBACK_TO` — recado recipient the folder is announced to.

With either one unset the send route answers `500` with a message saying so, and the overlay
stays usable (the comments stay in the browser until it is configured).

## UI flow

Two pills sit in the bottom-right corner of every page:

- **Normal mode / Review mode** is the review switch. On, the page is covered by a crosshair
  layer and dragging draws a rectangle; off, the page is normal again (links, hovers). It never
  opens the panel by itself.
- **N comments** counts every unsent comment (regions, page comments, general) and opens or
  closes the panel, in either mode.

1. Turn **Review mode** on, then drag a rectangle over any part of the page. On release a
   comment box opens next to it; **Save** keeps the comment as a numbered marker on the page.
2. Click a marker (or **Edit** in the panel) to change a region comment or **Delete** it.
3. The **This page** tab comments on the current page URL only; page comments can be edited and
   deleted in place and are listed with the page they belong to.
4. The **General** tab takes free-text comments about the whole prototype.
5. **Send all** posts everything. On success the comments are cleared and the status line shows
   the folder that was written; on failure the comments stay and the status line shows the error.

Drag the panel by its header to move it anywhere in the viewport; the position is remembered in
`localStorage` and clamped back inside the viewport when the window shrinks. The draw layer does
not take the wheel or trackpad, so the page still scrolls in review mode.

Comments are kept in `localStorage` (`forge.feedback.v1`) until they are sent, so they survive
navigation and reloads. The panel lists every comment with the page it belongs to; markers for
other pages are hidden until you go back to them.

## What a region comment captures

- page URL and viewport size
- the rectangle in page coordinates
- the visible text inside the rectangle (trimmed, capped at 1 KB)
- short CSS paths of the elements under the rectangle
- a PNG crop of the region

The crop uses `navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true })`, asked once
per review session; one frame is grabbed per comment, cropped to the rectangle (devicePixelRatio
and scroll accounted for), scaled to at most 900 px wide, and the track is stopped when review
mode ends or the comments are sent. If the owner refuses the screen capture the comment is kept
without a PNG.

## Output

```
$FEEDBACK_DIR/feedback-2026-12-01T09-41-22.512Z/
  feedback.md    page comments, then general comments, then each region comment
  region-1.png   one per region comment that has a crop
```

`feedback.md` carries, per region: number, URL, rect, captured text, CSS path, comment, image
link; per page comment: the page URL and the text. After writing the folder the server runs:

```sh
recado send "$FEEDBACK_TO" --kind message "<N region + P page + M general comments> <absolute path to feedback.md>"
```

(`recado send` takes exactly two positional arguments, so the path travels inside the message.)

## Limits

Prototype tooling, not production: no tests, comments are not synced across tabs or browsers,
and a large number of PNG crops can fill `localStorage` (the overlay then drops the images and
keeps the text).
