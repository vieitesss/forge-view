// What changes the Diff shows: the whole pull request, or one of its commits. A scope carries the
// commit it names when it is one commit's Diff, so the History that picks it and the Diff that shows
// it speak of the same change; src/commit-files.ts reads a commit's files when the Diff needs them.

import type { Commit } from "../github/index.ts";

/** The scope of the Diff: all of the pull request's changes, or one commit's. */
export type DiffScope = { kind: "all" } | { kind: "commit"; commit: Commit };

/** The scope the Diff opens on: the whole pull request. */
export const ALL_CHANGES: DiffScope = { kind: "all" };

/** The History entry key of the synthetic All changes entry, which the all-changes scope marks. */
export const ALL_CHANGES_KEY = "all";

/** The History entry key a scope marks: the synthetic All changes entry, or the commit's own entry. */
export const scopeKey = (scope: DiffScope): string => (scope.kind === "all" ? ALL_CHANGES_KEY : `commit:${scope.commit.oid}`);

/** A commit's short sha as History and the Diff title write it. */
const shortSha = (commit: Commit): string => commit.abbreviatedOid || commit.oid.slice(0, 7);

/** The words a scope puts on the Diff pane: today's label for all changes, and the commit's short sha
 * and first line of its message for one commit. */
export const scopeWords = (scope: DiffScope, allLabel: string): string => {
  if (scope.kind === "all") return allLabel;
  const subject = scope.commit.headline.split("\n")[0]?.trim() || "(no message)";
  return `commit ${shortSha(scope.commit)} · ${subject}`;
};
