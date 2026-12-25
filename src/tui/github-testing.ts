// Shared GitHub transport for tests that only need a tracked repository with no commits: its
// default branch head answers null, and every other GitHub request is 404.

import type { GhTransport } from "../github/index.ts";

/** A GitHub transport whose repository has no commits, as Home's and the Repository view's tests
 * build their app on. */
export const NO_COMMITS: GhTransport = async (request) =>
  request.path === "graphql"
    ? { status: 200, body: JSON.stringify({ data: { repository: { defaultBranchRef: null } } }), stderr: "", headers: {} }
    : { status: 404, body: "", stderr: "", headers: {} };
