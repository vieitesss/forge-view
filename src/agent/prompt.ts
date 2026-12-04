// The prompts a run is given, each pure: the Agent Sessions' `pr-body` and `resolve-conflicts`, the
// Thread's first turn, and the Handoff turn that continues it. Pure, so the rules they state are
// readable here and testable without the SDK.

import { parseRepo } from "../repo-id.ts";
import type { ItemKind } from "../github/types.ts";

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

/**
 * A head branch a command and a prompt may carry: git's own ref characters, and nothing that a
 * shell, a Markdown backtick or a line of the prompt could read as its own — a leading `-`
 * reads as an option, `..` is a range, a `.lock` component or an empty path component is not a
 * ref git accepts. GitHub can report a legal ref that this refuses, so every caller checks
 * before it hands one on.
 */
export const isLegalBranchName = (ref: string): boolean =>
  /^[A-Za-z0-9._/-]+$/.test(ref) &&
  !ref.startsWith("-") &&
  !ref.includes("..") &&
  // `git check-ref-format` refuses these path shapes: no component ends `.lock`, and no
  // leading, trailing or doubled slash.
  !/\.lock(\/|$)/.test(ref) &&
  !ref.startsWith("/") &&
  !ref.endsWith("/") &&
  !ref.includes("//");

/** The owner's three layouts: work repositories, personal ones, and the one always-at-home repo. */
const workspaceOf = (owner: string, name: string, number: number): Workspace => {
  // GitHub's owner and repository names are case-insensitive: `Vieitesss` is the same owner.
  const personal = owner.toLowerCase() === "vieitesss";
  if (personal && name.toLowerCase() === "dotfiles") {
    return {
      layout: "Workspace. `vieitesss/dotfiles` always lives at `~/dotfiles`:",
      clone: "~/dotfiles",
      worktree: `~/dotfiles-wt/pr-${number}`,
    };
  }
  if (personal) {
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

/**
 * The layout's rules in sentences a prompt can carry: where the clone is, and which worktree of
 * it holds the branch the run works on.
 */
const workspaceRules = ({ layout, clone, worktree }: Workspace, headBranch: string): string[] => [
  layout,
  `- run \`git worktree list\` in \`${clone}\` and work in the worktree that has \`${headBranch}\` checked out;`,
  `- if none has it, run \`git fetch origin -- '${headBranch}'\` in \`${clone}\` and create a worktree at \`${worktree}\` from the fetched head branch, then work there.`,
];

/**
 * The rules that keep a session that only reads from touching the owner's work. A run that may
 * write adds its one write after these lines; a Thread's first turn states them whole.
 */
const readOnlyRules = [
  "Safety. In every checkout you see:",
  "- Never commit, push, switch branches, reset, stash or discard changes.",
  "- Do not edit any files.",
];

/**
 * The text of the one prompt a `pr-body` session runs. Throws when `repo` is not `owner/name`
 * or when the head branch is not a name a command may carry.
 */
export function buildPrBodyPrompt(input: PrBodyPromptInput): string {
  const repo = parseRepo(input.repo);
  if (!repo) throw new Error(`not an owner/name repository: ${input.repo}`);
  if (!isLegalBranchName(input.headBranch)) throw new Error(`not a legal branch name: ${input.headBranch}`);
  const { layout, clone, worktree } = workspaceOf(repo.owner, repo.name, input.number);
  return [
    `Update the body of one pull request: ${repo.display}#${input.number}, head branch \`${input.headBranch}\`.`,
    `URL: ${input.url}`,
    "The PR exists. Update its body with `gh pr edit`; never create a PR.",
    "Use your /visual-pr skill for the body.",
    "",
    ...workspaceRules({ layout, clone, worktree }, input.headBranch),
    "",
    "If there is no local clone to work in, work through `gh` only, with no checkout, and do not clone anything.",
    "",
    ...readOnlyRules,
    "- The only write is the PR body, through `gh pr edit`.",
    "",
    "Finish with one line saying what you changed in the PR body.",
  ].join("\n");
}

export interface ResolveConflictsPromptInput {
  /** `owner/name`, in GitHub casing. */
  repo: string;
  number: number;
  /** The PR's head branch: the one branch the run may commit to and push. */
  headBranch: string;
  /** The PR's base branch: the one branch the run merges in. */
  baseBranch: string;
  url: string;
}

/**
 * The text of the one prompt a `resolve-conflicts` session runs: merge the base branch into the
 * head branch, resolve what conflicts, run the checks, push the head branch. Throws when `repo`
 * is not `owner/name`, when either branch is not a name a command may carry, or when the two
 * branches are one: the push of the head would then be a push onto the base.
 */
export function buildResolveConflictsPrompt(input: ResolveConflictsPromptInput): string {
  const repo = parseRepo(input.repo);
  if (!repo) throw new Error(`not an owner/name repository: ${input.repo}`);
  if (!isLegalBranchName(input.headBranch)) throw new Error(`not a legal branch name: ${input.headBranch}`);
  if (!isLegalBranchName(input.baseBranch)) throw new Error(`not a legal branch name: ${input.baseBranch}`);
  if (input.headBranch === input.baseBranch) {
    throw new Error(`head and base are the same branch: ${input.headBranch}`);
  }
  const workspace = workspaceOf(repo.owner, repo.name, input.number);
  return [
    `Resolve the conflicts on one pull request: ${repo.display}#${input.number}, head branch \`${input.headBranch}\`, base branch \`${input.baseBranch}\`.`,
    `URL: ${input.url}`,
    "The PR exists and GitHub cannot merge it. Merge its base branch into its head branch and resolve what conflicts, so GitHub can merge it.",
    "",
    ...workspaceRules(workspace, input.headBranch),
    "",
    "This session edits files, so it runs in that worktree: there is no gh-only path.",
    "",
    "Rules. In that worktree:",
    "- Run `git status --porcelain` in it first. If it prints anything, stop and report what is uncommitted; never stash, reset or discard a change.",
    `- Run \`git fetch origin\`, then merge the base branch in with \`git merge origin/'${input.baseBranch}'\`. Never rebase. Never force push.`,
    "- Resolve every conflict that merge leaves. If a conflict's intent is unclear, run `git merge --abort` and report what was unclear; do not guess.",
    "- Run the repository's own checks — the gate its documentation names, such as `bun run check` in forge-view. If they fail, do not push: report what failed.",
    `- Commit the merge, then push only the head branch: \`git push origin HEAD:'${input.headBranch}'\`. Never touch any other branch.`,
    "",
    "Finish with one line saying what you merged, resolved and pushed.",
  ].join("\n");
}

export interface ThreadPromptInput {
  /** `owner/name`, in GitHub casing. */
  repo: string;
  number: number;
  /** An issue or a pull request: what the agent reads to answer. */
  kind: ItemKind;
  title: string;
  /** What the owner said in the Thread's first turn. */
  question: string;
}

/**
 * The text of the prompt a Thread's first turn runs: the Item it is about, the rules that keep the
 * run from writing, and the owner's first question. Every later turn sends only the owner's words,
 * because the run resumes this session and its history already carries these rules. Throws when
 * `repo` is not `owner/name`.
 */
export function buildThreadPrompt(input: ThreadPromptInput): string {
  const repo = parseRepo(input.repo);
  if (!repo) throw new Error(`not an owner/name repository: ${input.repo}`);
  const { layout, clone } = workspaceOf(repo.owner, repo.name, input.number);
  const what = input.kind === "issue" ? "an issue" : "a pull request";
  return [
    `A Thread about one Item: ${repo.display}#${input.number}, ${what}: ${input.title}`,
    "The owner asks questions about it, in a conversation that continues across turns. Answer them.",
    "Ask the owner with AskUserQuestion when only they can decide something; the answer comes back to you.",
    "",
    ...readOnlyRules,
    "- You read; you never write. The Thread is for answers, so nothing you would change is applied.",
    "",
    layout,
    `- read \`${clone}\` when it is there, and \`gh\` for what it is not: never clone anything;`,
    "- say where an answer comes from when it matters: the checkout, `gh`, or what you cannot see.",
    "",
    input.question,
  ].join("\n");
}

/**
 * The text of the prompt a Thread's Handoff turn runs: the owner's `/handoff` skill, on the session
 * the Thread already has. It is the one turn that may write — a resumed session still carries the
 * first turn's "you never write", so this prompt lifts that rule for the one document the run
 * leaves in `directory`, and for nothing else. That directory is the one `writeDecision` allows, so
 * the prompt says where the write may land and the run never has to ask the shell. Its first line is
 * the skill's invocation. Throws when `repo` is not `owner/name`.
 */
export function buildHandoffPrompt(repo: string, number: number, directory: string): string {
  const parsed = parseRepo(repo);
  if (!parsed) throw new Error(`not an owner/name repository: ${repo}`);
  return [
    `/handoff Continue the work on ${parsed.display}#${number}.`,
    "This turn is the one exception to the Thread's rule that you never write: write the handoff document with the `Write` tool.",
    `Write it in \`${directory}\`, the one directory this turn may write in: one file there, named for what you hand over.`,
    "Write no other file, and edit nothing.",
  ].join("\n");
}
