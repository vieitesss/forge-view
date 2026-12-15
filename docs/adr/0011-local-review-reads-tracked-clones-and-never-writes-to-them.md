# Local review reads the owner's clones through git and never writes to them

On 2026-12-15 the owner decided that Forge View reviews local work as well as pull requests. The owner tracks a clone by the path of its main checkout, and only a clone of a Tracked Repository: tracking a clone whose remote is not on the Allowlist first offers to track that repository, then tracks the clone. Forge View finds the clone's worktrees itself and shows each one with unreviewed work as a Local branch on Home. It reads them by running `git` and polls them like it polls GitHub: every worktree every 10 seconds, the open Local branch every 2 seconds. It never runs `git fetch` or any command that changes a repository, its refs or its working tree.

A Local branch compares against the merge-base of its HEAD with `origin/<default branch>`, or its pull request's base when it has one. Its Unpushed changes compare against its pull request's head, or its upstream branch when it has no pull request. Its Notes stay in Forge View, as ADR 0009 sets out, keyed by repository and branch name rather than worktree path. Every Note now has an Anchor, the commit or working tree its lines were read from, in place of always the pull request's head.

## Considered Options

- Tracking any git repository, with or without a GitHub remote: rejected, because every section on Home is a Tracked Repository, and tracking reuses Search, untracking and the Allowlist.
- Tracking each worktree, or scanning a parent folder for clones: rejected, because worktrees come and go, and one path per clone keeps up with them.
- Watching the filesystem instead of polling: rejected, because watchers are unreliable across worktrees and large repositories, and polling matches ADR 0002.
- One Home row for a pull request and its Local branch: rejected, because the pushed and local states differ, and a Note would not say which one it belongs to.
- Fetching before comparing: rejected, because it writes to the owner's repository.

## Consequences

- A base or upstream is only as fresh as the owner's last `git fetch`. When a pull request's head is not in the clone, Unpushed changes compare against `origin/<branch>` and say so.
- Untracking a repository forgets its Tracked Clones and its Local branches' Notes, and leaves the clones on disk untouched.
- A Note written on one commit's Diff shows on the pull request's whole Diff only while its lines still stand on head. Otherwise the agent compares the two and asks the owner what to do.
