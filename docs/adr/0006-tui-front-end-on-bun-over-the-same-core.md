# Forge View adds a TUI front end on Bun over the same core

On 2026-12-06 the owner decided to add a second front end to Forge View, a TUI started with `bun src/main.ts tui`. It lives in this repository beside `src/web` and uses the same core modules: `src/github`, `src/store`, `src/poller`, `src/agent`, and `src/implement`. The website stays.

The TUI uses the experimental `tui` npm package from `vercel-labs`, pinned to exactly `0.2.1`. One patch rides on that pin: `patches/tui@0.2.1.patch` drops the Markdown renderer's ` (url)` suffix, and it must be carried over or dropped on each `tui` bump. Because `vercel-labs` promises API changes before `1.0`, the repository bumps the pin on purpose as `tui` releases land. The TUI runs on Bun, the same runtime as the server. It does not use `tui`'s `scriptc` native binary, because `bun:sqlite`, `Bun.spawn`, and the Claude Agent SDK do not compile with it.

Only one front end runs against a given store at a time. Each front end runs its own poller and live Agent Sessions. Starting a second front end on a store that another instance already uses warns the owner and does not refuse.

On 2026-12-09 the owner approved the layout from hand-drawn sketches (`ez` Scenes, round 7):

- Lists show two-row Items with a Preview on the right. Home shows In-flight PRs and Pinned Issues, grouped by repository. A Tracked Repository's view has PRs and Issues tabs, each with an Open and a Closed list.
- An Item page has Overview, History and Diff tabs, and a header with the state, flags and Link count. Its Links open in a list over the page, grouped by Link type, with empty groups hidden. Opening a Link pushes the current Item onto a navigation stack, which the breadcrumb shows from `Home`.
- The Diff has a file tree on the left and the files stacked on the right. It shows Split when the diff area has at least 120 columns and Stacked otherwise, and remembers the owner's choice. Long lines scroll sideways; wrapping is a remembered option that breaks at the last space.
- Search, opened from any screen, replaces the repository picker, and tracks and untracks repositories.
- States and flags use Nerd Font octicons, the same icons and colours the website uses. List rows show the icon alone; the Item header and the Preview add the word.

The TUI has no Relation Graph. The Agent Panel's TUI layout is still open.

The same day the owner approved the keymap, drawn in sketch round 8:

- Keys follow vim. `j`/`k` move in a list or scroll a text screen, `d`/`u` and `ctrl-d`/`ctrl-u` move half a page, and `gg`/`G` go to the first and last line. `enter` or `l` opens, and `h` or `esc` goes back one step on the navigation stack.
- `J`/`K` scroll the Preview. Tabs answer to their number and to `g` plus their initial, such as `gd` for the Diff.
- `o` opens the thing under the cursor on GitHub, and `y` copies a link to it.
- Untracking a repository (`x`) and updating a branch (`U`) ask for a y/n confirm.
- Footers show only the common keys; `?` shows every key for the current screen.
- Search takes letters as its query. `ctrl-n`/`ctrl-p` move while typing, and `tab` moves focus to the results, where the list keys work.
- `R` reloads what is on screen from GitHub at once. The top-right corner always shows how old the data is, such as `updated 40s ago`, and shows when GitHub's rate limit pauses polling.

On 2026-12-10 the owner added a wide Item layout and resizable dividers. At 150 columns or wider, the Item page shows Overview on the left and History on the right under the full-width header, separated by a `│` divider, while the Diff stays full width. Overview defaults to 80 columns, clamped between 60 and 40 columns short of the page width, and History prose caps at 80 columns inside its pane. The owner resizes the split with `<`, `>`, and `=` (4 columns per step, reset to 80) or by dragging the divider, and the width is remembered in the store under `tui.item.split`. The Diff file tree uses the same pattern while shown. It defaults to 30% of the Diff, clamped to at least 20 columns for the tree and 40 for the patch. The owner resizes it by 4 columns with `<` and `>`, resets it to 30% with `=`, or drags the tree edge with the left button. The store saves the width under `tui.diff.treeWidth`, and a missing or invalid value uses the 30% default. Because `tui`'s `runApp({ mouse: true })` stays on for the whole session and intercepts clicks and wheel events, `src/tui/app.ts` instead toggles SGR button-drag mouse reporting (`\x1b[?1002h\x1b[?1006h`) only while the active screen draws a draggable divider, and turns it off on every other screen, when the terminal narrows below 150 columns, when the Diff hides its tree, and on exit.

The same day the TUI gained a dark palette matching the website's dark scheme in `src/web/styles.ts`, plus a dark focus tint (`#14202b`). On startup in a TTY, `src/tui/app.ts` sends one OSC 11 query (`\x1b]11;?\x1b\\`) after `runApp` takes over the terminal. A terminal that never answers it is asked its scheme instead: Rex, the owner's terminal, answers neither OSC 10 nor OSC 11, so the same startup write turns on DEC mode 2031 (`\x1b[?2031h`) and asks its scheme (`\x1b[?996n`), which Rex answers `\x1b[?997;1n` for dark and `\x1b[?997;2n` for light, and reports again on every change while the mode is on. Those reports are private CSI sequences, which `tui`'s key reader drops, so `runTui` reads them off the same stdin chunks `tui` reads and `tuiParts` parses them (`schemeNotices` in `src/tui/palette.ts`, which carries a notice split across two chunks), then draws at once in that scheme's set, untinted, on the page the set was picked on, asks OSC 11 again for the page to retint it on, and redraws. The mode is given back (`\x1b[?2031l`) and the listener removed when the TUI stops; a suspend and resume keep both, since `tui` only pauses stdin. `tuiParts` intercepts the terminal's `reply` key before any screen sees it, reads only OSC 11 background responses, selects the dark palette when Rec. 709 luminance is below 0.5, and redraws. The reply's colour also retints the palette's bands: the focused row, a diff's added, removed and hunk lines, and the panel are blended onto the page the terminal reported, each keeping the side of the page and about the contrast ratio it stands at against the page its set was picked on, `#0e0e0f` for the dark set and white for the light one. Absolutes could hold for one page only: `DARK`'s bands sit 1.03–1.24:1 off `#0e0e0f`, and those same values come out below `#1e1e1e`, `#282c34` and `#2e3440`, where an added line would read as a hole in the page. Each tone then moves away from the focused band and the page, its hue kept, only as far as AA's 4.5:1 on both of them needs — toward black over a light pair, toward white over a dark one, and the other way when a page leaves no room on the first side, which is what a page lighter than `#0e0e0f` costs. The five tones must also stay at least 9 apart in plain RGB channels, so a set is the one to draw in only when every tone holds AA on the focused band and the page and the two nearest tones are that far apart: the bands' own side of the page first, the page's other side when only that side holds. A page near mid-grey leaves white 4.24:1 on a band blended above it, and both sides squeeze the five tones into near-white or near-black about 1 apart; such a page keeps AA on the focused band and gives the page behind the row way to 3.8:1, where the tones read, stay apart and keep their hue. Until a reply arrives, or when a terminal never answers, the TUI stays on the light palette, as it stands.

## Considered Options

- Compile the TUI with `tui`'s `scriptc` native binary. The owner rejected this because `bun:sqlite`, `Bun.spawn`, and the Claude Agent SDK do not compile with it.
- Refuse to start a second front end on the same store. The owner rejected this because a warning informs the owner without blocking startup with a lock.
- Replace the website with the TUI. The owner rejected this because the website stays as the other front end over the same core.
- Show the Preview below the list with one-row Items. The owner chose the Preview on the right because two-row Items show the flags without cutting the title.
- Draw the Relation Graph on `tui`'s braille canvas. The owner rejected this because a list of Links, opened with one key, answers the same question in less space.
- No reload key, relying on the poller as the website does. The owner rejected this because after acting on GitHub elsewhere, the owner wants the change on screen without waiting for the next check.
- Plain Unicode symbols instead of Nerd Font icons. The owner rejected this because current terminal fonts include Nerd Font glyphs, and the octicons match the website.
- Enable `runApp({ mouse: true })` for the whole TUI session. Rejected because it disables the terminal's own text selection everywhere and routes clicks and wheel events into `tui` parts.
- A manual light/dark theme setting or `COLORFGBG` detection. Rejected because OSC 11 reads the terminal's actual background with no configuration, while `COLORFGBG` is inconsistent across terminals.

## Consequences

- Pinning `tui` to an exact version avoids surprise breaks from pre-`1.0` releases and requires deliberate upgrades when `tui` ships changes.
- Running two front ends against one store duplicates GitHub polling and splits live Agent Session state, so the startup check warns the owner instead of locking the store.
- The TUI needs a Nerd Font in the owner's terminal. Without one, icons show as missing-glyph boxes.
- While a draggable divider is on screen, native terminal text selection requires the terminal's mouse-bypass modifier, such as Option or Shift drag. On every other screen and narrow view, native text selection works without a modifier.
- A terminal that ignores both OSC 11 and DEC mode 2031 stays on the light palette, and a dark terminal draws in the light palette until the OSC 11 reply or the first scheme notice arrives.
- The sketches live outside the repository, in `.agents/sketches/tui-r8/`, and are not kept with the code. The full keymap lives in `docs/tui-keymap.md`.
