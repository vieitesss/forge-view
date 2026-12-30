# Forge View

A local, single-user TUI that shows GitHub issues and pull requests the way its owner wants to navigate them.

## Language

**Tracked Repository**:
A GitHub repository the owner has explicitly listed in the allowlist. Only Tracked Repositories are ever shown or fetched. The owner tracks a repository from Search or the command line, and untracks one from Search. Untracking forgets everything Forge View held about it.
_Avoid_: Watched repo, synced repo, project

**Tracked Clone**:
A local clone of a Tracked Repository that the owner has listed by the path of its main checkout. Forge View finds the clone's worktrees on its own and only reads them. Untracking the repository forgets its Tracked Clones.
_Avoid_: Local path, workspace, checkout

**Allowlist**:
The owner's configured set of Tracked Repositories. Never derived from an organization or account.
_Avoid_: Whitelist, workspace

**Item**:
An issue or a pull request in a Tracked Repository.
_Avoid_: Ticket, thread, card

**Screen**:
One whole view of the TUI under its top bar: Home, a Repository view, an Item page or Search. Screens stack: opening one puts it over the current one, and going back returns to the one under it, as the breadcrumb shows. A floating window opened over a Screen, such as the Links list, is not a Screen.
_Avoid_: Route, panel

**Home**:
The first Screen: every In-flight PR, Local branch and Pinned Issue, grouped by Tracked Repository. A Tracked Repository with none of these is left off Home.
_Avoid_: Dashboard, inbox, landing page

**In-flight PR**:
An open pull request the owner authored in a Tracked Repository. Home shows every In-flight PR.
_Avoid_: My PRs, active work, WIP

**Local branch**:
One worktree of a Tracked Clone, named by its branch, that has commits not on its base or uncommitted changes. Home shows it in its repository's section, under its In-flight PR when it has one, and its page shows its Diff and History. A worktree git marks prunable, whose folder or git link is gone, still shows on Home, marked `prunable` with its path, so the owner can see which to remove; Forge View runs no git in it and opens no page for it.
_Avoid_: Local PR, worktree (that is git's), WIP

**Unpushed changes**:
What a Local branch holds beyond its last pushed commit: its local commits and its uncommitted changes, taken together. The last pushed commit is its pull request's head when it has one, and otherwise its upstream branch.
_Avoid_: Local changes, ahead

**Pinned Issue**:
An open issue in a Tracked Repository that the owner has put on home by hand, shown in its repository's section below the In-flight PRs. A Pinned Issue stops being one when it closes, when the owner unpins it, or when its repository leaves the Allowlist.
_Avoid_: Watched issue, bookmark, starred issue, followed issue

**Link**:
A reference from one Item to another, found in an Item's body or comments, or recorded by GitHub as a closing reference or as the sub-issue relation between an issue and its parent. A Closing Link means the pull request closes the issue; a sub-issue Link means one issue is the other's parent; any other Link means "relates to".
_Avoid_: Connection, edge

**Label**:
A name and colour a repository puts on its Items to sort them, as GitHub holds it. Forge View only reads Labels.
_Avoid_: Tag

**Search**:
A picker, opened from any Screen, that finds Items by number, title or GitHub link and Tracked Repositories by name, among what Forge View already holds. Past queries that match come first, then pull requests, issues, repositories and Local branches. Older closed Items it does not hold are not found by title or bare number. A reference that names one repository, written as `repo#123` or pasted as a GitHub link, always offers its Item when that repository is a Tracked Repository, and otherwise says the repository is not tracked and offers to track it.
_Avoid_: Command palette (it runs no commands), quick open, finder

**Query history**:
The last 50 queries the owner opened a repository, an Item or a Local branch from in Search, each kept once, at its latest use. Search lists up to five of them, the latest or the ones that match what is typed, and `ctrl-r` brings them back one by one. Untracking a repository forgets every query that opened something in it.
_Avoid_: Recent searches, search log

**Preview**:
A summary of the Item focused in a list, shown beside that list: its state, title, flags, Link count, Labels and its body. Moving the focus changes the Preview; opening the Item leaves the list. On Home and the Repository view `tab` moves the keys into the Preview, so the list keys scroll its body.
_Avoid_: Detail pane, peek, inspector, quick look

**Mark**:
The state or flag one Item carries: an Item's state, a pull request's review flag, its checks, Copilot's Verdict and a review's own state. A Mark's Tone is the colour role it is drawn in. The TUI draws a Mark as a glyph and a word.
_Avoid_: Status, badge, indicator

**Scroll mark**:
The count of lines a pane holds above or below what it shows, drawn on the pane's border as `↑ N more lines` or `↓ N more lines`. It is not a Mark.
_Avoid_: Scroll indicator, overflow hint

**Copilot Verdict**:
The outcome Copilot's latest review states on a pull request. There are three: Approval recommended (green), Needs a closer look (blue), Changes recommended (yellow).
_Avoid_: Copilot status, AI score

**TUI**:
Forge View's interactive terminal front end, and its only one, for browsing Tracked Repositories and their Items.
_Avoid_: CLI, console, terminal app, terminal client

**Repository view**:
The Screen for one Tracked Repository, with Code, PRs and Issues tabs. Code shows the default branch: its README, files and history. PRs and Issues each have an Open and a Closed list and a Preview.
_Avoid_: Repo view, repo page

**Code**:
The Repository view's tab that shows the default branch: its README, files and history. It has two columns at every width: History over Files on the left, and on the right one pane showing the README, an open file, or an open commit with its message and Diff.

**Default branch**:
The branch GitHub names as a Tracked Repository's default; the Repository view shows it as GitHub holds it.

**Item page**:
The Screen for one Item, with Overview, History, Diff and Files panes; an Issue has only Overview and History. The page has two columns at every width: History over Files on the left, and on the right one pane showing the Overview or the Diff. `H` and `F` hide a left pane, which folds to its title line; with both hidden, a one-cell rail shows `H` and `F`.
_Avoid_: Item view, detail page

**Links list**:
The box, opened over the Item page or the Preview on Home and the Repository view, that lists the focused Item's Links grouped by Link type.
_Avoid_: Links tab

**Labels list**:
The box, opened over the Item page or the Preview on Home and the Repository view, that lists all of the focused Item's Labels.
_Avoid_: Labels tab, tag window

**File jump**:
The text the owner types after `;` to move the cursor in Files to the file whose name contains it, names that start with it first, on the Item page, the Local branch page and the Code tab. It takes every printable key until `enter` opens the file or `esc` puts Files back as it was.
_Avoid_: File search, filter, typeahead

**Note**:
A comment the owner or an agent writes in Forge View on a range of lines in a Diff, of a pull request or a Local branch, with the replies under it. A Note never reaches GitHub. It is open until the owner or an agent resolves it, and outdated once the lines at its Anchor no longer stand on the current version.
_Avoid_: Comment (that is GitHub's), annotation, remark, review

**Anchor**:
The version of a file a Note was written on: a commit, or a Local branch's working tree. A Note shows inline on any Diff where its lines still stand as they did in its Anchor.
_Avoid_: Commit Note, base, ref

**GitHub Comment**:
A comment on an Item as GitHub holds it, written on its conversation or inline on a pull request's diff, Copilot's included. Forge View only reads GitHub Comments; the Diff shows the inline ones beside the Notes.
_Avoid_: Review comment, Copilot comment

**Comments**:
The Notes and inline GitHub Comments on a pull request's Diff, taken together. `fv notes` lists a pull request's Comments, and the Diff draws each one as a box under its lines. One of them is a Note or a GitHub Comment, never just "a Comment".
_Avoid_: Feedback, review

**Note composer**:
The box, opened over the Diff, where the owner writes a Note, a reply, or an edit of their own Note.
_Avoid_: Editor, textarea

**Selection**:
The lines of a Diff the owner holds with `V` to write a Note on. It stays inside one hunk, and `esc` drops it.
_Avoid_: Range, highlight

**Debug mode**:
A run of the TUI the owner starts with debugging turned on, in which they can write Debug comments about the TUI itself. Without it, the TUI shows and does nothing of Debug mode.
_Avoid_: Dev mode, inspector

**Debug comment**:
A remark the owner writes in Debug mode about what the TUI shows or does at that moment, optionally pointing at a rectangle of the screen, for an agent to act on in Forge View's own code. It never leaves the owner's machine, and it is gone once an agent has dealt with it.
_Avoid_: Note (that is on a Diff), Comment, bug report, snag
