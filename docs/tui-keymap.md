# TUI keymap

Key bindings for the TUI front end, matching the `help()` entries in `src/tui/`. `?` draws them as
the named sections this file's headings name — `Everywhere`, `Home`, `Repository view`, `Item page`,
`History`, `Diff`, `Diff, tree focused`, `Diff, diff focused`, `Diff, on a box`, `Local branch page`,
`Search`, `Debug pointing` — under a title that names the screen (`Keys on the Diff`). Each heading's table names every
key its help section draws, so a key every screen answers is in `Everywhere` and in the section of the
screen that answers it. `Note composer` and `Debug comment composer` are the headings with no section
to draw: those boxes hold `?` as the text a body asks its question with.

## Everywhere

Everywhere outside a text field. The overlay keeps the keys that reach past the screen — `?`, `esc`,
`q`, `ctrl-c` — in each screen's `Everywhere` section, and words the rest for the screen it is on.

| Key | Action |
|---|---|
| `j`/`k`, `↑`/`↓` | move in a list; scroll on a text screen (Overview, Diff, Code) |
| `d`/`u`, `ctrl-d`/`ctrl-u` | move half a page, on the same target as `j`/`k` |
| `gg` / `G` | first / last row or line |
| `enter`, `l` | open the focused Item, repository header or Local branch row (lists); `l` unfolds (History, Diff tree) |
| `h`, `esc` | go back by popping the navigation stack (Home does nothing; in History and Diff, `h` acts inside the pane and `esc` goes back) |
| `J`/`K` | scroll the Preview one line |
| `D`/`U` | scroll the Preview half a page |
| `1`/`2`/`3`/`4` | switch tabs or panes: `1`/`2`/`3` on the Repository view (Code, PRs, Issues); on the Item page, `1`/`3` switch the right pane between Overview and Diff (an Issue has only Overview) and `2`/`4` focus the left column's History and Files (an Issue has only History); on the Local branch page, `1`/`3` focus the right Diff and `2`/`4` focus the left column's History and Files |
| `tab` / `shift+tab` | switch focus between the panes: the list and the Preview, the History, Files and README or open file panes on Code, the Item page's drawn panes History, Files and the right pane, or the Local branch page's History, Files and right Diff; `shift+tab` walks a cycle backwards |
| `o` | open the thing under the cursor on GitHub |
| `y` | copy a link to the thing under the cursor |
| `p` | pin or unpin the focused issue (Home unpins a Pinned Issue; Repository view, Search results, and Item page pin or unpin) |
| `/` | open Search |
| `R` | reload what is on screen now (Item page and Diff reload that Item forced plus its repository listing; Repository view reloads the default branch and that repository, and retries a failed open file; Home reloads every repository Home shows; Local branch page reloads its branch's clone; Search does nothing) |
| `?` | open the help overlay with every key for the current screen (`?` or `esc` closes it) |
| `q` | quit on Home; go back everywhere else |
| `ctrl-c` | quit (in Search, close Search) |

Footers show only the common keys plus `? help`, except Search and active overlays, and except an
empty Home: with no rows it says only the keys it answers, so `o y link` is not among them.

In Debug mode — `FORGE_VIEW_DEBUG=1`, and never a normal run — `ctrl-o` is answered before the screen
on top and before any box of its own, so it works in a text field too: it stops the frame it was
pressed on and starts pointing at it, and `enter` moves on to the comment's composer, which holds every
key until the comment is saved or thrown away. `ctrl-o` again throws it away from either. The footer
offers it as `ctrl-o debug comment`, and `?` lists it under `Everywhere`, both only in Debug mode. See
`GLOSSARY.md` for **Debug mode** and **Debug comment**.

The top-right corner always shows the data age, such as `fetched 40s ago`: it is when Forge View fetched what is on screen, not when an Item changed on GitHub. On the Code tab it names the commit whose README or open file is on screen, or the branch's commit while a History commit's Diff is open, before the age (`main @ abc1234 · fetched 40s ago`). After `R` it reads `reloading…`, then `fetched just now`. While GitHub's rate limit is spent it reads `GitHub rate limit: resumes HH:MM`. In Debug mode a `debug` mark stands before it, and while a Debug comment is pointed at or written the whole bar is the one the comment froze.

## Debug pointing

What `ctrl-o` starts in Debug mode, over every screen, before the composer: the frame stops where it
is drawn, and the owner sets the rectangle the comment points at, by dragging the mouse over the cells
it covers or with the keys. The rectangle is drawn with an inverted edge over the frozen cells, which
keep what they drew, and it is kept while the remark is written. The footer lists these keys, and `?`
opens a box with them as `?` does over every screen.

| Key | Action |
|---|---|
| `h`/`j`/`k`/`l`, `←`/`↓`/`↑`/`→` | move the rectangle one cell; it starts as the one cell in the middle of the frame |
| `shift+←` / `shift+→` | one column narrower or wider; the rectangle's corner stays put |
| `shift+↑` / `shift+↓` | one row shorter or taller |
| `mouse drag` | set the rectangle over the cells it covers, kept inside the frame |
| `enter` | move on to the composer, with or without a rectangle |
| `?` | open the box that names these keys; `?` or `esc` closes it |
| `esc`, `ctrl-o` | discard the comment and give back the screen it froze |

## Debug comment composer

What pointing's `enter` opens in Debug mode: a remark about what is on screen, in a box over the bottom
rows of the frozen frame, with the rectangle the owner set drawn above it. The frame around the box is
the one the comment is about, and it does not move while the box is open. It holds every key, the mouse
included, `?` as text — `ctrl-c` is the one key the app still answers, so these keys are documented
here and nowhere in the box.

| Key | Action |
|---|---|
| `enter` | save the Debug comment as a file in the `debug/` folder beside the store |
| `shift-enter` | start a new line in the remark |
| `backspace`, `delete`, `ctrl-w`, `ctrl-k`, `alt-b`/`alt-f`, `←`/`→`, `home`/`end` | edit the remark, as Search's query row does |
| paste | the lines as they were copied |
| `esc`, `ctrl-o` | discard the remark and give back the screen it froze |
| `ctrl-c` | quit |

## Home

| Key | Action |
|---|---|
| `enter`, `l` on a repository group header | open that repository |
| `enter`, `l` on a Local branch row | open its Local branch page |
| `r` | open the focused row's repository |
| `L` | open the focused Item's Links list, over the Preview |
| `t` | open the focused Item's Labels list, over the Preview |
| `J`/`K`, `D`/`U` | scroll the Preview one line, or half a page |
| `w` | wrap the Preview's code lines, or cut each at the pane's edge (`tui.overview.wrap`, the setting the Overview shares; on by default) |
| `←` / `→` | step the Preview's code sideways by 4 columns while wrapping is off, with the keys in the Preview; the prose around it stays put |
| `tab` / `shift+tab` | switch focus between the list and the Preview; with the Preview focused, the list keys scroll it. A repository header's Preview is a summary nothing scrolls, so `tab` leaves the keys in the list |
| `p` | unpin the Pinned Issue |
| `o` | open on GitHub |
| `y` | copy the link |
| mouse wheel | wherever the keys are: over the list, move the cursor one stop, stopping at the ends; over the Preview, scroll it by 3 rows. A terminal too narrow for a Preview leaves the list alone to answer. The mouse is the app's while a list is drawn, so selecting text needs the terminal's bypass modifier (shift or option); the page behind the help ignores it, and an open Links or Labels list takes it, as below |
| mouse click | a left click on either row of an Item or Local branch, or on a repository header, puts the keys in the list and the cursor on it; a second click on it, with nothing in between, does what `enter` does. A click elsewhere in the list only moves the keys to it, and one on a Preview that takes keys moves them there, as `tab` does |

With no rows to draw — an empty Allowlist, or Tracked Repositories that hold nothing — Home says so
in the middle of the body, and the keys above need a row that is not there. `?` then draws one
`Everywhere` section of the keys that still work — `/`, `?`, `q`/`ctrl-c`, and `R` while a Tracked
Repository is watched — and the footer says the same.

## Repository view

The view opens on Code, the README of the default branch, drawn as Markdown in the right pane under
the tabs, with the History pane above the Files pane in the left column at every width.
It draws the cached README at once and reads the head and then its README from GitHub in the
background; the old README stays until the new one lands. The History lists the default branch's
commits newest first, its cached first page drawn at once and the head's page read after the README
and the tree. The Files tree reads after the README and is kept from the cache; a new tree keeps the
folders the owner opened open and the cursor on the same path, at about the same height. The
top-right corner names the branch's commit (or an open file's commit) before the data age (`main @ abc1234 · fetched 4s ago`).
A commit with no README, a repository with no commits, an untracked repository, a README too large to
inline and a failed read each say so in the pane (a failed read keeps what was drawn and names the
failure).

| Key | Action |
|---|---|
| `enter`, `l` | open the Item (PRs and Issues tabs); in the Files tree, open a file or focus it when already open, and `l` unfolds a folder |
| `1`/`2`/`3`, `gp`/`gi` | switch between the Code, PRs and Issues tabs (`gp`/`gi` reach PRs and Issues) |
| `j`/`k`, `d`/`u`, `gg`/`G` | move in a list, the History list or the Files tree, or scroll the README or open file on Code (`j`/`k`, `d`/`u`, `gg`/`G` as under Everywhere) |
| `L` | open the focused Item's Links list, over the Preview; on Code with an open commit that names a pull request, open that pull request's Item page |
| `t` | open the focused Item's Labels list, over the Preview |
| `tab` / `shift+tab` | switch focus between the list and the Preview, or between History, Files and the README or open file on Code |
| `J`/`K`, `D`/`U` | scroll the Preview one line, or half a page |
| `w` | wrap the README's, open file's or Preview's code lines, or cut each at the pane's edge (`tui.overview.wrap`, shared with the Overview; on by default) |
| `←` / `→` | step the README's, open file's or Preview's code sideways by 4 columns while wrapping is off; the prose around it stays put |
| `c` | toggle Open or Closed for the active list tab only; the tab label shows which (`PRs · closed`) |
| `p` | pin or unpin the Issue |
| `x` | untrack the repository, after `Untrack owner/name? y/n` |
| `o` | open the focused Item, History commit, README, open file, commit Diff file, or the commit when it has none, on GitHub |
| `y` | copy the link to the focused Item, History commit, README, open file, commit Diff file, or the commit when it has none |
| mouse wheel | wherever the keys are: on PRs and Issues, over the list, move the cursor one stop, stopping at the ends; over the Preview, scroll it by 3 rows. A terminal too narrow for a Preview leaves the list alone to answer. The mouse is the app's while a list is drawn, so selecting text needs the terminal's bypass modifier (shift or option); the page behind the help ignores it, and an open Links or Labels list takes it, as below, and a report never answers or cancels the untrack question |
| mouse click | on PRs and Issues, a left click on either row of an Item puts the keys in the list and the cursor on it; a second click on it, with nothing in between, does what `enter` does. A click elsewhere in the list only moves the keys to it, and one on the Preview moves them there, as `tab` does |

### Code

The History pane sits above the Files pane in the left column at every width. A hidden pane folds to
its title line in place and the pane beside it takes the room; with both hidden the left column is a
one-cell rail offering `H` and `F`. The History shows the default branch's commits newest first: each
row is the short sha, the subject cut to fit and the age at the right edge, with the author beside a
subject when there is room. Its cached first page draws at once even from an older head; the page for
the head on screen is read after the README and the tree and replaces it, keeping the cursor on the
same commit when it is still listed. A page for a head no longer shown, or a repository untracked
since, is dropped. Moving the cursor within 10 rows of the end reads the next page once from the same
sha and adds it; the last row says `loading…`, or why it failed. Moving onto the end again, or `R`,
tries a failed page again. At the end no more is asked. A failed first page says so in
the pane and leaves Files and the README alone; no request leaves during the poller's back-off, and
a rate limit starts it. `H` and `gh` share the Item page's stored History choice. In History `o`/`y`
use the commit's GitHub page, and `esc`/`gr` close an open file or commit as from Files. `enter` on a
History commit opens its Diff in the right pane with its changed files in the Files pane, closing an
open file and keeping the keys in History; its cached files draw at once, otherwise it says
`loading…`, and a failed read says why in the pane (a rate limit backs off). `R` retries a failed
commit and a second `enter` on the same commit reads nothing more. The pane's title names the open
commit, the top-right corner keeps naming the branch's commit, and the History keeps a marked row
while the head of the keys is elsewhere. An open commit draws its message wrapped to the pane, then
one line `AUTHOR · AGE · #NUMBER TITLE` cut to the pane with missing parts left out, then its
changed-file and line totals, above its Diff under the pane's title; blank lines in the message stay,
and the section scrolls away with the Diff, starting at its top when the commit opens (`gg` returns
to it). A message longer than a third of the pane's rows is cut with `… N more lines · m`; `m`, from
any of the three panes, shows the whole message and again cuts it while that commit stays open, and
a resize recuts it; a shorter message offers no `m`. The section is no file: `space` does nothing on
its rows, `o`/`y` on them name the commit's GitHub page, and `]`/`}` and `enter` in Files go to the
patch. While the files load or fail the section still shows without totals, with `loading…` or the
reason under it. `esc` and `gr` close the commit; leaving the tab keeps it, as it keeps an open file.
The Files and Diff keys are the Diff's below, and without Notes or Comments their Note and box keys
do nothing. While a commit is open, `o`/`y` name the Diff's file when the cursor has one, else the
commit's GitHub page — from the Diff or its Files pane, on its section's rows, while it loads, after
a failure and on an empty commit; the README's page is never used while a commit is open, and from
History they name the row under the cursor. `L`, from any of the three panes, opens the pull
request's Item page when the commit names one and does nothing otherwise; coming back finds the
commit as it was. The tree's width is the one the Item page and the Diff remember.

| Key | Action |
|---|---|
| `H` | show or hide the History pane (remembered); showing it from the rail restores the divider |
| `gh` | focus the History list, showing it when hidden |
| `F` | show or hide the Files pane (remembered); showing it from the rail restores the divider |
| `gf` | focus the Files tree, showing it when hidden |
| `;` | start the File jump: put the keys on Files as `gf` does, then type part of a file's name (see Item page, File jump); over an open commit it moves in that commit's tree |
| `go` / `gd` | focus the README, open file or commit Diff |
| `tab` / `shift+tab` | while the left column shows, switch focus between History, Files and the README, open file or commit Diff, skipping hidden panes; on the rail it does nothing |
| `<` / `>` / `=` | while the left column shows, narrow the left column by 4 columns, widen it by 4 columns, or reset it to its share (remembered; not on the rail) |
| `gr` | close the open file or commit and show the README with its scroll kept |
| `esc` | close the open file or commit from either pane; with neither open, go back |
| `m` | on an open commit whose message is cut to a third of the pane, show the whole message, or cut it again; offered only when the message is tall enough |
| `L` | on an open commit that names a pull request, open that pull request's Item page; offered only when there is one |
| `enter`, `l` | in the Files tree, open a file or focus it when already open; on a History commit `enter` opens its Diff beside its files, and in the commit's Files `enter`/`l` jump to the file's patch |
| mouse drag on the divider | while the left column shows, press the left button on the blank column between the left column and the README and drag to resize the left column (remembered) |
| mouse wheel | wherever the keys are: over the History or the Files tree, move that list's cursor one stop, as `j` and `k` do; over the README or an open file, scroll it by 3 rows; an open commit's patch too, where the cursor stays on its row until a key moves it |
| mouse click | a left click focuses the pane under the pointer and moves its cursor to the row; a click on the README, an open file, a border or an empty part only focuses; a second click on the same row, with nothing in between, does what `enter` does there, and folds or unfolds a folder |

### Code, Files focused

With the keys in the Files tree, `j`/`k`, `d`/`u` and `gg`/`G` move as under Everywhere; `space`
and `l` work on folders, and `h` walks up the tree folding as it goes.

| Key | Action |
|---|---|
| `space` | fold or unfold the folder |
| `l` | unfold the folder |
| `h` | close an open folder, or go to the folder that holds the row |

### Code, History focused

With the keys in the History list, `j`/`k`, `d`/`u` and `gg`/`G` move as under Everywhere; `o`/`y`
use the commit's GitHub page, `enter` opens the selected commit's Diff in the right pane and its files
in Files, and `tab` walks on to Files and the README. Moving the cursor fetches nothing but the next
page near the end; a failed next page retries by moving onto the end again or `R`. Opening a commit
closes an open file; `R` retries a failed commit read, and `esc` or `gr` closes the commit.

| Key | Action |
|---|---|
| `j`, `k`, `↑`, `↓` | move the cursor one commit |
| `d`, `u`, `ctrl-d`, `ctrl-u` | move half a page |
| `gg` / `G` | first / last commit |
| `enter` | open the selected commit's Diff in the right pane, with its files in the Files pane |
| `tab` / `shift+tab` | switch focus between History, Files and the README or commit Diff, skipping hidden panes |
| `o` / `y` | open or copy the selected commit on GitHub |

## Item page

The page has two columns at every width. The left column holds `2 History` over `4 Files` on a PR
(History alone on an Issue), and the right pane holds `1 Overview` or `3 Diff`, its title naming
both tabs. A hidden pane folds to its title line in place and the pane beside it takes the room;
with both hidden the left column is a one-cell rail offering `H`, and `F` on a PR.

`H` and `F` hide or show their left pane (remembered); hiding the pane that holds the keys hands
them to the right pane. `2`/`gh` and `4`/`gf` show their pane when hidden and focus it without
changing the right pane; `1`/`go` and `3`/`gd` switch the right pane without moving the left
column. `enter` or `l` in Files opens that file in the right Diff.

| Key | Action |
|---|---|
| `1`/`2`/`3`/`4`, `go`/`gh`/`gd`/`gf` | on the right pane, Overview or Diff (`1`/`go` or `3`/`gd`; Issues have no Diff); in the left column, History or Files (`2`/`gh` or `4`/`gf`, showing the pane when hidden); `3`/`gd` focus the patch and `4`/`gf` the Files tree, revealing it when hidden; Issues have no Diff or Files panes |
| `;` | on a PR, start the File jump: put the keys on Files as `gf` does, then type part of a file's name (see File jump) |
| `tab` / `shift+tab` | cycle the drawn panes History, Files and the right pane, skipping hidden ones; `shift+tab` walks a cycle backwards |
| `H` | hide or show the History pane in the left column (remembered) |
| `F` | on a PR, hide or show the Files pane in the left column (remembered) |
| `<` / `>` / `=` | narrow the left column by 4 columns, widen it by 4 columns, or reset it to its share (remembered; only while the left column shows, not on the rail) |
| `w` | wrap the Overview's code lines, or cut each at the pane's edge (`tui.overview.wrap`, remembered between runs; on by default) |
| `←` / `→` | step the Overview's code sideways by 4 columns while wrapping is off; the prose around it stays put |
| mouse drag on the divider | press the left button on the blank column between the left column and the right pane and drag to resize the left column (remembered; only while the left column shows) |
| mouse wheel | wherever the keys are: over the History or the Files tree, move that list's cursor one stop, as `j` and `k` do; over the Overview or the Diff's patch, scroll it by 3 rows, and the Diff's cursor stays on its row until a key moves it |
| mouse click | a left click focuses the pane under the pointer and moves its cursor to the row; a click on the Overview's text, a border or an empty part only focuses; a second click on the same row, with nothing in between, does what `enter` does there, and folds or unfolds a folder |
| `L` | open the Links list (every Item tab, Diff included) |
| `t` | open the Labels list (every Item tab, Diff included) |
| `U` | update the branch when behind its base, after `Update branch? y/n` |
| `p` | pin or unpin the Issue |
| `o` | open on GitHub |
| `y` | copy the link |

### File jump

What `;` opens over Files, from any pane: the footer shows the text typed and which match the cursor is on.
It holds every printable key, `?`, `/`, `q` and `;` included, and the page ignores the mouse; any other key
does nothing, except `ctrl-c` and Debug's `ctrl-o`.

The text matches anywhere in a file's own name, ignoring case; the folders in its path do not count. The
names that start with it come first, then the rest, each in the tree's order. The cursor goes to the first
match, and only the closed folders that hold it are open. With no text, the cursor and the folders
are as they were before the jump.

In every file row that matches, every occurrence of the text in the name is marked yellow, those of the
current match more strongly. Folders are never marked.

| Key | Action |
|---|---|
| letters | type part of a file's name |
| paste | type the pasted text, each line break as a space; it is never `enter` |
| `backspace` | delete a character |
| `ctrl-n`, `↓` / `ctrl-p`, `↑` | go to the next or the previous match, round the ends |
| `enter` | end the jump and do what `enter` does on that file in Files; with no match, nothing |
| `esc` | end the jump and put back the focus, the cursor, the folders and the view, hiding Files again if `;` showed it |

### History

Commits, comments, reviews and review threads, newest first. A thread nests under the review its
first comment came from, as GitHub shows it, and indented; a review that only left inline comments
shows too. Each thread keeps its own fold and its own place under the cursor.

| Key | Action |
|---|---|
| `enter` | on All changes, show the whole pull request in the Diff; on a commit, show that commit's changes in the Diff (the first time asks GitHub, then reads the cache); elsewhere nothing |
| `space` | toggle the entry's fold (a commit and All changes are one line; a review's fold hides the threads it started) |
| `h`/`l` | fold / unfold the entry |
| `o`/`y` | open or copy the focused entry (commit, review, comment, or thread) on GitHub |
| `gd` on a thread | jump to the thread's file and line in the Diff |

The History opens with an **All changes** entry above the newest event; the entry whose scope the
Diff shows carries a band while the History is not focused, and the cursor's own band takes over
while it is. Moving the cursor asks GitHub for nothing.

On a Local branch the History lists **All changes** (the branch's base to the working tree),
**Unpushed** (the last pushed commit to the working tree, when it is not the base), **Uncommitted**
(HEAD to the working tree, when it is not clean), then each local commit newest first. Unpushed hides
when there is no last pushed commit or it equals the base, says `vs origin/<branch> (PR head not
fetched)` when it falls back to the origin branch, and says `PR head not fetched — run git fetch` when
the PR head and the origin branch are both missing; Uncommitted hides when the tree is clean. Commits
not yet pushed carry a `local` mark. `enter` shows the entry's Diff; `gd` does nothing.

### Links list

| Key | Action |
|---|---|
| `j`/`k`, down/up | move |
| `o`/`y` | open or copy the Link's Item on GitHub |
| `enter`, `l` | open the Link, pushing the current Item onto the navigation stack |
| `h`, `esc`, `L`, `q` | close the Links list |
| mouse wheel | over the box, move one Link a report, stopping at the ends; outside it, nothing, and the page behind does not move |
| mouse click | a left click on either row of a Link puts the list's keys on it; a second click on it, with nothing in between, opens it. A click on a heading or outside the box does nothing |

### Labels list

| Key | Action |
|---|---|
| `j`/`k`, `↑`/`↓` | scroll one line |
| `d`/`u` | scroll half a page |
| `gg` / `G` | first / last Label |
| `t`, `esc`, `h`, `q` | close the Labels list |
| mouse wheel | over the box, scroll one line a report; outside it, nothing, and the page behind does not move |
| mouse click | does nothing: the list has no row to pick |

### Diff

The keys that work whichever pane has the focus.

| Key | Action |
|---|---|
| `a` | return to the whole pull request's changes from a commit's Diff |
| `tab` / `shift+tab` | on the Item page, cycle the drawn panes History, Files and the right pane (see Item page); on the Local branch page, cycle Files, Diff and History skipping hidden ones; `shift+tab` walks the cycle backwards |
| `space` | fold or unfold: a folder or a file in the tree, the file under the patch's cursor, or a Note's box |
| `]`/`[` | next or previous file |
| `}`/`{` | next or previous hunk |
| `n`/`N` | next or previous box of the pull request's Comments — a Note or a GitHub Comment, inline or in an Outdated section — opening the file that holds it |
| `zz` / `z space` / `z enter` | scroll so the cursor's row sits at the centre, the bottom, or the top of the pane |
| `F` | show or hide the Files pane in the left column (remembered) |
| `<` / `>` / `=` | narrow the left column by 4 columns, widen it by 4 columns, or reset it to its share (remembered; only while the left column shows, not on the rail; see Item page and Local branch page) |
| mouse drag on the divider | press the left button on the divider — the blank column between the left column and the right pane — and drag to resize the left column (remembered; only while the left column shows; see Item page and Local branch page) |
| mouse wheel | wherever the keys are: over the History or the Files tree, move that list's cursor one stop, as `j` and `k` do; over the Overview or the Diff's patch, scroll it by 3 rows, and the Diff's cursor stays on its row until a key moves it |
| mouse click | a left click focuses the pane under the pointer and moves its cursor to the row; a click on the Overview's text, a border or an empty part only focuses; a second click on the same row, with nothing in between, does what `enter` does there, and folds or unfolds a folder |
| `s` | switch between Split and Stacked (remembered) |
| `w` | turn line wrapping on or off (remembered) |
| `V` | start selecting the cursor's line, to write a Note on more than one |
| mouse drag | press the left button on a Diff line and drag to another to select the lines between, as `V` does, inside one hunk; a release on the pressed line is a click |
| `c` | write a Note on the selection, or on the cursor's line |
| `r` / `e` / `d` / `x` | on a box: reply to the Note, edit or delete one of its rows, or resolve it (see below) |
| `j`/`k` | while a selection is held, take it a line further, stopping at its hunk's edge |
| `o`/`y` | open or copy a link to the Diff's file at the cursor's line on GitHub; with a commit open on Code, on the commit's section rows or when the Diff has no file to name (while it loads, after a failure or on an empty commit), the commit's GitHub page |
| `esc` | cancel the selection; otherwise go back |

#### Diff, tree focused

| Key | Action |
|---|---|
| `l` | on a folder, unfold it; on a file, unfold it in the diff, jump to it, and focus the diff |
| `enter` | on a file, unfold it in the diff, jump to it, and focus the diff; on a folder, nothing |
| `h` | close an open folder; on a closed folder or a file, climb to the folder that holds it |

#### Diff, diff focused

| Key | Action |
|---|---|
| `h`/`l` | scroll sideways (nothing to scroll when wrapping) |
| `0` | return to the first column |

#### Diff, on a box

A box is a Note or a GitHub Comment, drawn under the lines it covers or in an Outdated section;
`n`/`N` walk them, and these keys act on the one the cursor's row is part of — its Note, or a reply
under it. A GitHub Comment is GitHub's, so `r`, `e`, `d` and `x` on one are refused with a short
message and nothing is written. Off a box, `d` is the half page it is everywhere else.

| Key | Action |
|---|---|
| `r` | open the composer for a reply to the Note; `ctrl+s` saves it, `esc` discards it |
| `e` | open the composer on the Note's or the reply's own body, yours only; an agent's row is refused |
| `d` | delete the Note and its replies, or one reply, yours only; `Delete the Note? y/n` first, where `y` deletes and any other key keeps it |
| `x` | resolve the Note, folding its box, or reopen it, unfolding it |

#### Note composer

What `c` opens over the Diff — and `r` and `e` on a box: a Note's body, on the lines the box's border
names. It holds every key while it is open, the mouse included, `?` as the text a body asks its question
with — `ctrl-c` is the one key the app still answers, so these keys are documented here and nowhere in
the box.

| Key | Action |
|---|---|
| `enter` | start a new line |
| `backspace`, `delete`, `ctrl-w`, `ctrl-k`, `alt-b`/`alt-f`, `←`/`→`, `home`/`end` | edit the body, as Search's query row does |
| paste | the lines as they were copied |
| `ctrl+s` | write what the box is for: the Note, the reply, or the body it was opened on |
| `esc` | discard what the box holds and close it |
| `ctrl-c` | quit |

## Local branch page

One Local branch's file tree, Diff and History, opened from a wait-free local clone. It opens on
**All changes**, draws the History in the left column over the Files tree and the Diff in the right
pane at every width, and names the branch to the poller's faster loop while open.

At every width the left column holds `2 History` over `4 Files` in an even split, and the
right pane is the Diff alone. Its title is `3 Diff` for All changes, and otherwise names the scope
it shows: `3 commit <sha> · <subject>`, `3 Unpushed` or `3 Uncommitted`. A hidden pane folds to its
title line in its place and the pane beside it takes the room; with both hidden the left column is a
one-cell rail holding `H` at its top and `F` at its middle, with no divider. `H` and `F` hide or
show their pane (remembered); hiding the pane with the keys hands them to the right pane. `1`/`go`
and `3`/`gd` focus the right Diff without moving the left column; `2`/`gh` and `4`/`gf` focus the
History or the Files tree, showing it when hidden, without changing the Diff. `enter` or `l` on a
file in Files opens the Diff at that file with the keys on it. The left column's width is
`tui.diff.treeWidth` (shared with the Diff tree): `<`, `>` and `=` or dragging the divider resize it
whenever the column shows, whatever the Diff shows, and the rail has no divider. With fewer than six
rows one left pane opens — the one with the keys, or History when the right pane has them — and
nothing is written to the settings until there is room.

| Key | Action |
|---|---|
| `1`/`2`/`3`/`4`, `go`/`gh`/`gd`/`gf` | focus the right Diff (`1`/`go` or `3`/`gd`) or the left column's History or Files (`2`/`gh` or `4`/`gf`, showing the pane when hidden) |
| `;` | start the File jump: put the keys on Files as `gf` does, then type part of a file's name (see Item page, File jump) |
| `tab` / `shift+tab` | cycle the drawn panes History, Files and the right pane, skipping hidden ones; `shift+tab` walks the cycle backwards |
| `H` | hide or show the History pane in the left column (remembered) |
| `F` | hide or show the Files pane in the left column (remembered) |
| `<` / `>` / `=` | narrow the left column by 4 columns, widen it by 4 columns, or reset it to its share (remembered; only while the left column shows, not on the rail) |
| mouse drag on the divider | press the left button on the blank column between the left column and the Diff and drag to resize the left column (remembered; only while the left column shows) |
| mouse wheel | wherever the keys are: over the History or the Files tree, move that list's cursor one stop, as `j` and `k` do; over the Diff's patch, scroll it by 3 rows, and the Diff's cursor stays on its row until a key moves it |
| mouse click | a left click focuses the pane under the pointer and moves its cursor to the row; a click on a border or an empty part only focuses; a second click on the same row, with nothing in between, does what `enter` does there, and folds or unfolds a folder |
| mouse drag on a Diff line | select lines as `V` does (see Item page, Diff) |
| `a` | show All changes in the Diff |
| `R` | reload the branch's clone now |

The Diff reuses the Item page's keys and panes, and the History reuses its keys and list. Notes work
on every one of its Diffs: a right-side Note on All changes, Unpushed or Uncommitted anchors to
`working tree`, a commit Diff's right side to the commit and its left side to its parent, and a
working-tree old side to the merge-base, the last pushed commit or HEAD. Outdated Notes are listed
as on a pull request.

## Search
The query edits like a shell line: letters land at the caret, and `backspace`, `delete`, `ctrl-d`,
`alt-d`, `ctrl-k` and a paste edit around it. A change of text starts the results again; moving the
caret leaves the results' cursor where it was.

A query is remembered when `enter` or `l` opens a page from its results. `ctrl-r` works from the query
and from the results, and puts the keys back on the query. Editing the query ends the recall.

A `Past queries` group stands above the results: the latest five while nothing is typed, else the latest
five holding every typed word, without the one typed. After any edit of the query, and when Search
opens, the cursor starts on the first of them, or on the first result when none shows. `enter` or `l`
there puts the query in the query row, and `p`, `x`, `o` and `y` do nothing. After that, and after
`ctrl-r`, the cursor starts on the first result, or on the first past query when there is no result,
until the next edit. When the past queries shown change, the cursor starts again the same way.

| Key | Action |
|---|---|
| `letters` | type at the caret |
| `←`/`→` | move the caret in the query |
| `alt-←`/`alt-→`, `ctrl-←`/`ctrl-→` | move it a word at a time |
| `home`/`end`, `ctrl-a`/`ctrl-e` | the query's start / end |
| `backspace` / `delete` | delete before / at the caret |
| `ctrl-d`, `alt-d` / `ctrl-k` | in the query: delete at the caret, a word after, or to the end |
| `tab` / `shift+tab` | switch focus between the query and the results; with results focused, `/` returns to the query |
| `ctrl-n`/`ctrl-p`, `↓`/`↑` | move in the results while typing |
| `j`/`k` | move in the results |
| `d`/`u`, `ctrl-d`/`ctrl-u` | move half a page of results |
| `gg` / `G`, `ctrl-t` / `ctrl-g` | first / last result, while typing and with the results focused |
| `enter`, `l` | open the result under the cursor (Item, repository, Local branch, or Track), or put the past query under it in the query row |
| `p` | pin or unpin the Issue |
| `x` | untrack the repository or the clone |
| `o`/`y` | open or copy the link |
| `ctrl-u` / `ctrl-w`, `alt-backspace` | clear the query or delete the word before the caret |
| `ctrl-r` | recall past queries, the latest first; after the oldest, back to what was typed |
| mouse wheel | over the results, move the cursor one row a report, stopping at the ends; the focus stays where it is. Elsewhere it does nothing. Search takes the mouse while it is open, so selecting text needs the terminal's bypass modifier (shift or option), and a report never answers or cancels the untrack question |
| mouse click | a left click on a result puts the keys in the results and the cursor on it; a second click on it, with nothing in between, does what `enter` does. A click on the query row puts the keys on the query; one on a heading, a blank line or outside the box does nothing |
| `esc`, `ctrl-c` | close Search and return to the screen it was opened from |
