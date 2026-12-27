# The owner's standing product rules

Between 2026-12-02 and 2026-12-11 the owner settled a set of small product rules while reviewing built work. They lived in a Manager's working notes, outside the repository; this record keeps them with the code so a later change does not reopen them.

- **Home shows no Ready-to-merge flag.** Whether an In-flight PR is ready to merge is read from the Marks it already carries, not from a Mark of its own.
- **The TUI Preview header stays as built on 2026-12-09.** It shows `updated`, and shows neither a checks count nor how far the branch is behind its base. On 2026-12-24 the owner allowed one addition: a row of the Item's Labels under the flags.
- **Pinned Issues are labelled on Home and marked with an icon on a repository's lists.** Home keeps its `Pinned` group label. A Tracked Repository's Issues list shows a pin icon at the right of a Pinned Issue's second row.
- **Code keeps its left column, History over Files, at every width.** On 2026-12-25 the owner ruled out a narrow layout that opens one pane and folds the others, which issue #82 had proposed below 150 columns.

The Allowlist boundary was decided the same day and is recorded in [ADR 0002](0002-read-only-github-via-polling-and-minimal-cache.md).

## Considered Options

The owner's notes record each rule as a ruling, without the reasons. The options it rules out:

- A Ready-to-merge flag on Home's In-flight PRs.
- A checks count and a behind-base count in the TUI Preview header.

## Consequences

- An agent that thinks one of these rules is wrong raises it with the owner instead of changing it in a Build.
- A rule a reviewer can check from a diff is repeated as a review rule in `CODING_STANDARDS.md`; this record is where the rule comes from.
