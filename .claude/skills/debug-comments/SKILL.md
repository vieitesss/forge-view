---
name: debug-comments
description: Find, read, reproduce, and resolve the owner's Debug comments about the Forge View TUI. Use when asked to check, triage, or fix Debug comments, or when reading files in a debug/ folder beside a Forge View store.
---

# Debug comments

A Debug comment is a JSON file the owner saves in Debug mode about what the Forge View TUI shows or does. Each file holds the remark, an optional rectangle of screen cells, the trail of recent actions, and the screen and app state at that moment.

## Where the files live

Debug comments live in a `debug/` folder beside the store file.

- Sandbox store: `.sandbox/debug/` inside this repository.
- Custom store: `debug/` in the same directory as `FORGE_VIEW_DB`.
- Default store: `debug/` beside the default store file (`~/.forge-view/debug/`).

Each file is named `<time>-<id>.json`. The timestamp prefix puts `ls` in the order the owner wrote them.

The `debug/` folder holds private content from the owner's repositories. Keep every file local. Never commit a Debug comment, quote private repository content in public issues or commits, or send it to any external service.

## Steps

1. List the `debug/` folder with `ls` so you see every pending Debug comment in write order.
2. Read each JSON file in full using the v1 format below.
3. For a visual or layout Debug comment, reproduce it in the sandbox before editing code.
   - Run `bun run sandbox` or drive the sandbox TUI with `.claude/skills/verify-forge-view/SKILL.md`, matching `term`, `sch`, `set`, `stack`, and `trail` from the file.
   - Capture a before TUI snap with `bun run fvv snap` (add `--ansi` when colour, focus, or highlight matters).
4. Fix the underlying TUI code and run `bun run check`.
5. For a visual or layout Debug comment, capture an after TUI snap in the sandbox to prove the fix.
6. Delete the Debug comment file to resolve it. A deleted file is gone; there is no separate state or reply to update.

Done when every targeted Debug comment has a verified fix, `bun run check` passes, and its file is deleted.

## File shape (v1)

Files use short fixed keys and omit fields that match their defaults.

### Top-level keys

| Key | Meaning |
| --- | --- |
| `v` | Format version (`1`). |
| `id` | Short identifier. |
| `at` | ISO-8601 UTC timestamp. |
| `c` | The owner's remark. |
| `r` | Optional pointed rectangle: `b` is `[x, y, w, h]`, and `t` is the rectangle's cells verbatim as one string per row. |
| `term` | Terminal size as `[cols, rows]`. |
| `sch` | Colour scheme, such as `"dark"` or `"light"`. |
| `set` | Stored TUI settings that differ from defaults. |
| `trail` | Up to 50 recent actions as `[action, screen]`, where `screen` is the Screen on top after the action. A mouse click is written as `"click x,y"`. |
| `stack` | Active Screens from bottom to top. Each entry has `s` for the Screen kind plus non-default fields such as `r` (repository), `n` (the Item page's number), `tab`, `list`, `f` (focused pane), a Search query, or on the Code tab an open file's `path` and `commit`, or an open commit's `commit` (full sha). |
| `panes` | One entry per drawn pane or floating window. |

### Pane keys

| Key | Meaning |
| --- | --- |
| `p` | Pane or floating window name. |
| `b` | Bounding box as `[x, y, w, h]`. |
| `bd` | Border code: `r` rounded, `s` square, `n` none. |
| `in` | Content inset as `[top, right, bottom, left]`. |
| `t` | Pane title. |
| `cur` | Cursor row index. |
| `sc` | Scroll offset. |
| `wrap` | Non-default wrap setting. |
| `rows` | Visible rows as structured data: item numbers, Mark codes, titles, or body lines. |
| `cut` | Map of row index to full untruncated text for any row truncated on screen. |
| `keys` | Key set for the footer or `?` help, written instead of drawn text. |

### Mark codes

| Group | Codes |
| --- | --- |
| State | `o` open, `d` draft, `m` merged, `c` closed |
| Review | `rv=ap` approved, `rv=ch` changes requested, `rv=rq` review requested |
| Checks | `ci✓` passing, `ci✗` failing, `ci•` pending |
| Copilot | `cv=ok` ok, `cv=look` look, `cv=chg` changes |

### Worked example

Repository view at 80x24:

```json
{"v":1,"id":"k3f9","at":"2026-12-14T10:42:07Z",
 "c":"Preview body sits 2 cells from its border, the list 1. Make them match.",
 "r":{"b":[40,5,10,3],"t":["│  Retries","│  stop at","│  once wh"]},
 "term":[80,24],"sch":"dark","set":{"tui.preview.wrap":1},
 "trail":[["/","search"],["a","search"],["enter","repo"],["j","repo"],["j","repo"]],
 "stack":[{"s":"home"},{"s":"repo","r":"acme/api","tab":"prs","list":"open","f":"list"}],
 "panes":[
  {"p":"top","b":[0,0,80,1],"rows":[["Forge View","Home › acme/api","poll 10:41"]]},
  {"p":"list","b":[0,1,40,22],"bd":"r","in":[0,1,0,1],"t":"Open 7","cur":2,"sc":0,
   "rows":[[51,"o rv=rq ci✓ cv=ok","Add retry budget"],[48,"o rv=ch ci✗ cv=chg","Cap retries on gh 502"]],
   "cut":{"1":"Cap retries on gh 502 and log the cap"}},
  {"p":"pre","b":[40,1,40,22],"bd":"r","in":[0,1,0,2],"wrap":1,
   "rows":[["#48 o rv=ch ci✗ cv=chg","Cap retries on gh 502 and log the cap","links 2"],["Retries stop at once when gh answers 502,"]]},
  {"p":"foot","b":[0,23,80,1],"keys":"j k enter tab w / ? q ctrl-o"}]}
```
