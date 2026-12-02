# GitHub is read-mostly, synced by polling into a minimal SQLite cache

Forge View reads GitHub through the machine's `gh` login, polling each Tracked Repository every 5 minutes. It also refreshes an Item when it is opened and backs off when the rate limit runs low. Results go into a minimal, machine-only SQLite database. Webhooks were rejected because they need a public URL, and Forge View binds only to `127.0.0.1`. The cache keeps only what the website and agents need, so the website can render instantly from it and refresh in the background.

Write operations are added one by one, only when a concrete use case justifies them, and they go through the same `gh` login. On 2026-12-02 the owner approved the first write. The owner can request a Copilot code review on a pull request in a Tracked Repository, always at review effort "balanced". One click sends the request with no confirmation step to the [Copilot code review REST endpoint](https://docs.github.com/en/rest/pulls/copilot-code-review) with body `{"review_effort":"balanced"}`. GitHub refuses a second request with HTTP 409 while one is pending, so the website shows the pending state.

On the same day the owner approved the second write. When a pull request in a Tracked Repository is open, behind its base branch, and GitHub's `viewerCanUpdateBranch` says the owner may push to it, the pull request page shows an "Update branch" button. One click sends GitHub's [`updatePullRequestBranch`](https://docs.github.com/en/graphql/reference/mutations#updatepullrequestbranch) mutation with `updateMethod: MERGE` and no confirmation step: merging the base branch in is the only method offered, with no rebase and no menu. A pull request that conflicts with its base instead says "Conflicts with base" and links to GitHub's conflict page (`<pull request url>/conflicts`), where a person resolves it; no agent resolves conflicts yet.

## Consequences

- Each Copilot code review request spends the owner's Copilot credits, roughly $0.25 to $5 per balanced review.
