// Asking Copilot for a code review: the one write in this layer, and the only call that
// does not go through `send` — a 409 is an answer, not a failure.

import { requireRepo } from "../repo-id.ts";
import type { GhRunner } from "./gh.ts";

/** What the write reported. Errors carry GitHub's words for the owner to read. */
export type CopilotRequestResult =
  | { status: "requested" }
  | { status: "already-pending" }
  | { status: "error"; message: string };

/** The effort every request asks for; the owner reviews the levels in the docs, not here. */
const REVIEW_EFFORT = "balanced";

/**
 * Requests a Copilot code review on one pull request (REST: 201 created, 409 when one is
 * already pending, 401/403/404/422/429/503 otherwise).
 *
 * The caller checks the repository is in the Allowlist: this layer knows no policy of its
 * own, and nothing here is ever asked of a repository the owner did not track.
 */
export async function requestCopilotReview(
  runner: GhRunner,
  repo: string,
  number: number,
): Promise<CopilotRequestResult> {
  const { owner, name } = requireRepo(repo);
  const response = await runner(
    ["api", "--include", "-X", "POST", `repos/${owner}/${name}/pulls/${number}/copilot-code-review`, "--input", "-"],
    JSON.stringify({ review_effort: REVIEW_EFFORT }),
  );

  if (response.status === 201) return { status: "requested" };
  if (response.status === 409) return { status: "already-pending" };
  return { status: "error", message: (response.body || response.stderr).slice(0, 400) || `HTTP ${response.status}` };
}
