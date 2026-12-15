// The one place that says what a repository is called. GitHub's `owner/name` is
// case-insensitive, so identity is the lowercase form: that is what the Allowlist, every
// cache key, and the poller's bookkeeping hold. The GitHub casing stays on
// the data (`Item.repo`, `RepoItems.repo`) and is what the pages show. An Item is also
// written down as text — `owner/name#123` or its GitHub URL — and that reference is read here
// too, by the Search picker, the Links in a body and the command line.

/** GitHub owners: alphanumeric words joined by single hyphens, no leading/trailing one. */
const OWNER_SHAPE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
/** GitHub names: letters, digits, `.`, `_`, `-`; never a dot segment. */
const NAME_SHAPE = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/**
 * A GitHub issue or PR URL, read from its start. Only github.com, and only those two paths; any
 * path, query or fragment after the number is left out of the match.
 */
export const GITHUB_URL = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)(?!\w)/;

/** An Item's reference written beside its number: `owner/name#123`, or the ownerless `name#123`. */
const QUALIFIED = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)#(\d+)$/;

export interface RepoName {
  /** Identity: the folded `owner/name`. Cache keys use `:` as a separator and neither shape allows it. */
  id: string;
  /** The text as written, in GitHub casing. */
  display: string;
  owner: string;
  name: string;
}

/** The name without its owner: `forge` for `acme/forge`, and a bare name as it is. */
export const repoShort = (repo: string): string => repo.split("/")[1] ?? repo;

/** The identity fold for any repository text, valid or not (Links read it out of free text). */
export const foldRepo = (repo: string): string => repo.toLowerCase();

/** The parts of an `owner/name` pair, or null when `text` is anything else. Never throws. */
export function parseRepo(text: string): RepoName | null {
  const [owner, name, ...rest] = text.split("/");
  if (rest.length > 0 || !owner || !name || owner.length > 39 || !OWNER_SHAPE.test(owner) || !NAME_SHAPE.test(name)) {
    return null;
  }
  return { id: foldRepo(text), display: text, owner, name };
}

/** `parseRepo` for callers with no other answer to a bad name than an error. */
export function requireRepo(text: string): RepoName {
  const parsed = parseRepo(text);
  if (parsed === null) throw new Error(`not an owner/name pair: ${JSON.stringify(text)}`);
  return parsed;
}

/** The identity of `text`; throws when it is not `owner/name`. */
export const repoId = (text: string): string => requireRepo(text).id;

/**
 * The Item a piece of text names: `owner/name#123`, the ownerless `name#123` Search narrows a
 * repository by, or a pasted GitHub issue or PR URL. `repo` is folded like every identity, and
 * carries no owner in the ownerless form. The number is whatever was written, because only the
 * caller knows the numbers it can ask for (a Search row, a page, a cache key). Null for any other
 * text.
 */
/** A Note's Subject, written as text: a pull request `owner/name#123` or a Local branch `owner/name@branch`. */
export const pullRequestSubject = (repo: string, number: number): string => `${repoId(repo)}#${number}`;
export const localBranchSubject = (repo: string, branch: string): string => `${repoId(repo)}@${branch}`;

/** The repository a Note's Subject names: the part before `#` or `@`. */
export const subjectRepo = (subject: string): string => {
  const marker = subject.search(/[#@]/);
  return marker === -1 ? subject : subject.slice(0, marker);
};

/** A Note Subject read from the command line: a pull request's repository and number, or a Local
 * branch's repository and branch name. */
export type SubjectText =
  | { kind: "pr"; repo: string; number: number }
  | { kind: "branch"; repo: string; branch: string };

/** A Local branch Subject as written: `owner/name@branch`, the branch kept as typed since git branch
 * names are case-sensitive. */
const LOCAL_BRANCH_SUBJECT = /^([^@\s]+\/[^@\s]+)@(\S+)$/;

/**
 * Reads a Note Subject from text: `owner/name@branch`, or an Item reference (`owner/name#123` or its
 * GitHub URL, read as `parseItemText` reads it). Null for anything else, including an ownerless
 * reference or a number a store cannot count.
 */
export function parseSubjectText(text: string): SubjectText | null {
  const written = text.trim();
  const local = LOCAL_BRANCH_SUBJECT.exec(written);
  if (local?.[1] !== undefined && local[2] !== undefined) {
    const repo = parseRepo(local[1]);
    if (repo !== null) return { kind: "branch", repo: repo.id, branch: local[2] };
  }
  const item = parseItemText(written);
  if (item === null) return null;
  const repo = parseRepo(item.repo);
  if (repo === null || !Number.isSafeInteger(item.number) || item.number <= 0) return null;
  return { kind: "pr", repo: repo.id, number: item.number };
}

export function parseItemText(text: string): { repo: string; number: number } | null {
  const written = text.trim().toLowerCase();
  const qualified = QUALIFIED.exec(written);
  if (qualified?.[1] !== undefined && qualified[2] !== undefined) return { repo: foldRepo(qualified[1]), number: Number(qualified[2]) };
  const link = GITHUB_URL.exec(written);
  if (link?.[1] !== undefined && link[2] !== undefined && link[3] !== undefined) {
    return { repo: foldRepo(`${link[1]}/${link[2]}`), number: Number(link[3]) };
  }
  return null;
}
