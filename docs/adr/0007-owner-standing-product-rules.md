# The owner's standing product rules

Between 2026-12-02 and 2026-12-11 the owner settled a set of small product rules while reviewing built work. They lived in a Manager's working notes, outside the repository; this record keeps them with the code so a later change does not reopen them.

- **The Relation Graph lays out with d3-force only.** No second layout engine and no hand-rolled force simulation sit beside it (`src/web/client/graph.ts`).
- **Home shows no Ready-to-merge flag.** Whether an In-flight PR is ready to merge is read from the Marks it already carries, not from a Mark of its own.
- **Bodies and comments never scroll inside the page.** An Item's body and each comment render at full height, so the page has one scrollbar.
- **Conflict Resolution is offered only on a pull request whose head branch lives in the same repository.** The run pushes `HEAD` to the head branch, and a fork's branch has no repository it could land in, so a cross-repository pull request offers none (`src/web/agent-panel.ts`).
- **The TUI Preview header stays as built on 2026-12-09.** It shows `updated`, and shows neither a checks count nor how far the branch is behind its base.
- **Pinned Issues are labelled on Home and marked with an icon on a repository's lists.** Home keeps its `Pinned` group label. A Tracked Repository's Issues list shows a pin icon at the right of a Pinned Issue's second row.

The Allowlist boundary and the one-click Copilot code review request were decided the same day and are recorded in [ADR 0002](0002-read-only-github-via-polling-and-minimal-cache.md). Prose size and fonts are review rules in `CODING_STANDARDS.md`.

## Considered Options

The owner's notes record each rule as a ruling, without the reasons. The options it rules out:

- A Ready-to-merge flag on Home's In-flight PRs.
- Bodies and comments capped in height with a scrollbar of their own.
- Conflict Resolution on a fork's pull request.
- A checks count and a behind-base count in the TUI Preview header.

## Consequences

- An agent that thinks one of these rules is wrong raises it with the owner instead of changing it in a Build.
- A rule a reviewer can check from a diff is repeated as a review rule in `CODING_STANDARDS.md`; this record is where the rule comes from.
