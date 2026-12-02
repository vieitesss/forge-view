// The prompt for a `pr-body` Agent Session: update one PR body with the owner's /visual-pr
// skill, from a checkout when the machine has one. Pure, so the rules it states are readable
// here and testable without the SDK.

import { parseRepo } from "../repo-id.ts";

export interface PrBodyPromptInput {
  /** `owner/name`, in GitHub casing. */
  repo: string;
  number: number;
  /** The PR's head branch, as GitHub reports it. */
  headBranch: string;
  /** The PR's URL: the agent's handle on the PR when it works without a checkout. */
  url: string;
}

/** Where the owner's layout keeps this repository's clone and this PR's worktree. */
interface Workspace {
  /** The layout in one sentence, ending in a colon: the bullets name that layout's paths. */
  layout: string;
  clone: string;
  worktree: string;
}

/** The owner's three layouts: work repositories, personal ones, and the one always-at-home repo. */
const workspaceOf = (owner: string, name: string, number: number): Workspace => {
  if (owner === "vieitesss" && name === "dotfiles") {
    return {
      layout: "Workspace. `vieitesss/dotfiles` always lives at `~/dotfiles`:",
      clone: "~/dotfiles",
      worktree: `~/dotfiles-wt/pr-${number}`,
    };
  }
  if (owner === "vieitesss") {
    return {
      layout: "Workspace. The owner's personal repositories live under `~/personal`:",
      clone: `~/personal/${name}`,
      worktree: `~/personal/${name}-wt/pr-${number}`,
    };
  }
  return {
    layout: `Workspace. If \`~/work/${owner}\` exists, the owner's work repositories live under it:`,
    clone: `~/work/${owner}/${name}`,
    worktree: `~/work/${owner}/${name}-wt/pr-${number}`,
  };
};

/** The text of the one prompt a `pr-body` session runs. Throws when `repo` is not `owner/name`. */
export function buildPrBodyPrompt(input: PrBodyPromptInput): string {
  const repo = parseRepo(input.repo);
  if (!repo) throw new Error(`not an owner/name repository: ${input.repo}`);
  const { layout, clone, worktree } = workspaceOf(repo.owner, repo.name, input.number);
  return [
    `Update the body of one pull request: ${repo.display}#${input.number}, head branch \`${input.headBranch}\`.`,
    `URL: ${input.url}`,
    "The PR exists. Update its body with `gh pr edit`; never create a PR.",
    "Use your /visual-pr skill for the body.",
    "",
    layout,
    `- run \`git worktree list\` in \`${clone}\` and work in the worktree that has \`${input.headBranch}\` checked out;`,
    `- if none has it, run \`git fetch origin ${input.headBranch}\` in \`${clone}\` and create a worktree at \`${worktree}\` from the fetched head branch, then work there.`,
    "",
    "If there is no local clone to work in, work through `gh` only, with no checkout, and do not clone anything.",
    "",
    "Safety. In every checkout you see:",
    "- Never commit, push, switch branches, reset, stash or discard changes.",
    "- Do not edit any files.",
    "- The only write is the PR body, through `gh pr edit`.",
    "",
    "Finish with one line saying what you changed in the PR body.",
  ].join("\n");
}
