# Forge View

A local, single-user app with a website and a TUI that shows GitHub issues and pull requests the way its owner wants to navigate them, with a local agent they can question about each one.

## Language

**Tracked Repository**:
A GitHub repository the owner has explicitly listed in the allowlist. Only Tracked Repositories are ever shown or fetched. The owner tracks a repository from Search or from its "not tracked" page, and untracks one from its sidebar entry. Untracking stops the repository's running Agent Sessions and forgets everything Forge View held about it, Agent Sessions included.
_Avoid_: Watched repo, synced repo, project

**Allowlist**:
The owner's configured set of Tracked Repositories. Never derived from an organization or account.
_Avoid_: Whitelist, workspace

**Item**:
An issue or a pull request in a Tracked Repository.
_Avoid_: Ticket, thread (reserved for agent conversations), card

**Related Repository**:
A Tracked Repository that Repo Mapping records as related to another Tracked Repository.
_Avoid_: Dependency, sibling repo

**Home**:
The first screen: every In-flight PR and Pinned Issue, grouped by Tracked Repository. A Tracked Repository with neither is left off Home.
_Avoid_: Dashboard, inbox, landing page

**In-flight PR**:
An open pull request the owner authored in a Tracked Repository. Home shows every In-flight PR.
_Avoid_: My PRs, active work, WIP

**Pinned Issue**:
An open issue in a **Tracked Repository** that the owner has put on home by hand, shown in its repository's section below the **In-flight PRs**. A Pinned Issue stops being one when it closes, when the owner unpins it, or when its repository leaves the **Allowlist**.
_Avoid_: Watched issue, bookmark, starred issue, followed issue

**Link**:
A reference from one Item to another, found in an Item's body or comments, or recorded by GitHub as a closing reference or as the sub-issue relation between an issue and its parent. A **Closing Link** means the pull request closes the issue; a sub-issue Link means one issue is the other's parent; any other Link means "relates to".
_Avoid_: Connection, edge (that word is for the drawing)

**Search**:
A picker, opened from any screen, that finds Items by number, title or GitHub link and Tracked Repositories by name, among what Forge View already holds. Pull requests come first, then issues, then repositories. Older closed Items it does not hold are not found by title or bare number. A reference that names one repository, written as `repo#123` or pasted as a GitHub link, always offers its Item when that repository is a Tracked Repository, and otherwise says the repository is not tracked and offers to track it.
_Avoid_: Command palette (it runs no commands), quick open, finder

**Preview**:
A summary of the Item focused in a list, shown beside that list: its state, title, flags, Link count and its body. Moving the focus changes the Preview; opening the Item leaves the list. On Home `tab` moves the keys into the Preview, so the list keys scroll its body.
_Avoid_: Detail pane, peek, inspector, quick look

**Mark**:
The state or flag one Item carries, named once for both front ends: an Item's state, a pull request's review flag, its checks, Copilot's Verdict and a review's own state. A Mark's **Tone** is the colour role it is drawn in. Each front end only draws a Mark: the website as an icon and a label, the TUI as a glyph and a word.
_Avoid_: Status, badge, indicator

**Relation Graph**:
A drawing of Items as nodes and Links as edges.
_Avoid_: Dependency graph, tree

**Copilot Verdict**:
The outcome Copilot's latest review states on a pull request. There are three: Approval recommended (green), Needs a closer look (blue), Changes recommended (yellow).
_Avoid_: Copilot status, AI score

**TUI**:
Forge View's interactive terminal front end, an alternative to the website for browsing Tracked Repositories and their Items.
_Avoid_: CLI, console, terminal app, terminal client

**Repository view**:
The TUI screen for one Tracked Repository, with PRs and Issues tabs, each with an Open and a Closed list and a Preview.
_Avoid_: Repo view, repo page

**Item page**:
The TUI screen for one Item, with Overview, History and Diff tabs.
_Avoid_: Item view, detail page

**Links list**:
The box, opened over the Item page or Home's Preview, that lists the focused Item's Links grouped by Link type.
_Avoid_: Links tab

## Agent work

**Agent Session**:
Any agent run started and driven entirely from Forge View. Every Thread, Triage, Repo Mapping, PR Body Update and Conflict Resolution is an Agent Session.
_Avoid_: Job, task, chat

**Thread**:
An Agent Session attached to exactly one Item, where the owner asks about it or has the agent work on it.
_Avoid_: Chat, session, global chat

**Activity**:
What an Agent Session did during one turn: the tool calls it made and the text it wrote between them, as they happened.
_Avoid_: Log, trace, transcript, steps

**Agent Panel**:
The panel beside an Item's page where the owner talks with that Item's Thread, starts its commands and follows its other Agent Sessions. The Agent button opens and folds it.
_Avoid_: Agent pane, Thread panel, chat window, sidebar

**Triage**:
An Agent Session that takes one Tracked Repository as input and ranks the open issues of that repository and its Related Repositories. Issues with a higher worth-implementing score rank higher.
_Avoid_: Prioritization, backlog grooming

**Ranking**:
The ordered list of issues, with scores, that a Triage produces.
_Avoid_: Backlog, priority list

**Repo Mapping**:
An Agent Session in which the owner tells the agent which relations between Tracked Repositories they care about, ending in the structured record of Related Repositories.
_Avoid_: Repo graph, dependency scan

**PR Body Update**:
An Agent Session, started from one Item's page, that rewrites the body of one of the owner's own open pull requests with the owner's `/visual-pr` skill. A run that was refused something reports it afterwards; it never asks for approval.
_Avoid_: Body rewrite job, description generator

**Conflict Resolution**:
An Agent Session, started from one Item's page, that merges the base branch of one of the owner's own open pull requests into its head branch, resolves the conflicts, runs the repository's checks, and pushes that head branch. The only Agent Session that writes to a branch; a PR that no longer conflicts offers none.
_Avoid_: Rebase job, merge bot, auto-merge

**Handoff**:
A document an Agent Session writes, using the owner's `/handoff` skill, so a different session in the terminal can continue the work.
_Avoid_: Export, prompt file

**Implementation**:
An open issue the owner hands to their own manager from the issue's page. Forge View starts the owner's manager on the issue in a Rex terminal, and does nothing else with it. It is not an Agent Session: the terminal drives it, so Forge View shows no output and keeps no record of it.
_Avoid_: Implement job, agent task, work session
