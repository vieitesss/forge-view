// What changes the Diff shows: the whole pull request or Local branch, its unpushed or uncommitted
// work, or one commit. A scope carries the commit it names when it is one commit's Diff, so the
// History that picks it and the Diff that shows it speak of the same change; src/commit-files.ts
// reads a commit's files when the Diff needs them.

import type { Commit } from "../github/index.ts";

/** The scope of the Diff: all changes, unpushed or uncommitted work, or one commit's. */
export type DiffScope =
  | { kind: "all" }
  | { kind: "unpushed" }
  | { kind: "uncommitted" }
  | { kind: "commit"; commit: Commit };

/** The scope the Diff opens on: the whole pull request or Local branch. */
export const ALL_CHANGES: DiffScope = { kind: "all" };

/** The Local branch's scope of commits after the last pushed one, up to the working tree. */
export const UNPUSHED: DiffScope = { kind: "unpushed" };

/** The Local branch's scope of the working tree against HEAD. */
export const UNCOMMITTED: DiffScope = { kind: "uncommitted" };

/** The History entry key of the synthetic All changes entry, which the all-changes scope marks. */
export const ALL_CHANGES_KEY = "all";

/** The History entry key of the Local branch's Unpushed entry. */
export const UNPUSHED_KEY = "unpushed";

/** The History entry key of the Local branch's Uncommitted entry. */
export const UNCOMMITTED_KEY = "uncommitted";

/** The History entry key a scope marks: a synthetic entry, or the commit's own entry. */
export const scopeKey = (scope: DiffScope): string => {
  if (scope.kind === "all") return ALL_CHANGES_KEY;
  if (scope.kind === "unpushed") return UNPUSHED_KEY;
  if (scope.kind === "uncommitted") return UNCOMMITTED_KEY;
  return `commit:${scope.commit.oid}`;
};

/** A commit's short sha as History and the Diff title write it. */
const shortSha = (commit: Commit): string => commit.abbreviatedOid || commit.oid.slice(0, 7);

/** The words a scope puts on the Diff pane: the caller's label for all changes, the Local page's
 * titles for Unpushed and Uncommitted, and the commit's short sha and first message line. */
export const scopeWords = (
  scope: DiffScope,
  allLabel: string,
  labels: { unpushed?: string; uncommitted?: string } = {},
): string => {
  if (scope.kind === "all") return allLabel;
  if (scope.kind === "unpushed") return labels.unpushed ?? "Unpushed";
  if (scope.kind === "uncommitted") return labels.uncommitted ?? "Uncommitted";
  const subject = scope.commit.headline.split("\n")[0]?.trim() || "(no message)";
  return `commit ${shortSha(scope.commit)} · ${subject}`;
};
