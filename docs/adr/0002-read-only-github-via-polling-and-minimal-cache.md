# GitHub is read-mostly, synced by polling into a minimal SQLite cache

Forge View reads GitHub through the machine's `gh` login, polling each Tracked Repository every 5 minutes. It also refreshes an Item when it is opened and backs off when the rate limit runs low. Results go into a minimal, machine-only SQLite database. Webhooks were rejected because they need a public URL, and Forge View binds only to `127.0.0.1`. The cache keeps only what the website and agents need, so the website can render instantly from it and refresh in the background.

Write operations are added one by one, only when a concrete use case justifies them, and they go through the same `gh` login. On 2026-12-02 the owner approved the first write. The owner can request a Copilot code review on a pull request in a Tracked Repository, always at review effort "balanced". One click sends the request with no confirmation step to the [Copilot code review REST endpoint](https://docs.github.com/en/rest/pulls/copilot-code-review) with body `{"review_effort":"balanced"}`. GitHub refuses a second request with HTTP 409 while one is pending, so the website shows the pending state.

## Consequences

- Each Copilot code review request spends the owner's Copilot credits, roughly $0.25 to $5 per balanced review.
