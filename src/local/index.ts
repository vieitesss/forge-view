// The local git module: read-only answers about the owner's clones. Nothing outside this folder runs
// git (ADR 0011).

export { type LocalError, type LocalErrorKind, type LocalResult } from "./git.ts";
export { githubRemote, mainCheckout } from "./repo.ts";
