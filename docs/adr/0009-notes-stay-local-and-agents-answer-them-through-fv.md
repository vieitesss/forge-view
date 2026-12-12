# Notes stay in Forge View, and agents answer them through the `fv` command line

On 2026-12-12 the owner decided that a Note, a comment on a range of lines in a pull request's Diff, lives only in Forge View's store and never reaches GitHub. The owner writes Notes in the TUI's Diff. An agent in the owner's terminal reads them with `fv notes owner/name#N`, which takes one pull request, fetches it once, and lists its open Notes beside its unresolved inline GitHub Comments. The agent answers with `fv note reply` and `fv note resolve`, and its replies are signed `agent`. Forge View starts no agent for a Note. GitHub Comments stay read-only, as ADR 0002 requires: `fv note reply` refuses them.

Notes are durable owner state, like Pinned Issues, not cache: a cache schema bump keeps them, closing or merging the pull request keeps them, and untracking the repository deletes them. A Note records the head commit, path, side, line range and the text of those lines. While the same text still stands at those lines on the current head, the Note is drawn inline; otherwise it is outdated and moves to its file's Outdated list.

## Considered Options

- A pending GitHub review that is never submitted: rejected, because it lives on GitHub, it can be submitted by mistake, and an agent's replies would be GitHub writes.
- Forge View starting an agent when a Note is written: rejected, because Forge View runs no agents. The owner runs them in the terminal, and any of them can call `fv`.
- Re-anchoring a moved Note by fuzzy text matching: rejected, because it can attach a Note to the wrong lines without telling anyone.

## Consequences

- Any agent that can run a command can work through a pull request's Notes; issue #26 adds `fv skill` to teach it how.
- Only Forge View sees a Note. Reviewers on GitHub never see the owner's Notes or the agent's replies.
- Each `fv notes` call costs one pull request fetch, never a scan of every pull request.
- A Note on lines that a later push changes stops being drawn inline, even when the change is unrelated to it.
