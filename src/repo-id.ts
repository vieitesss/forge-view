// The one place that says what a repository is called. GitHub's `owner/name` is
// case-insensitive, so identity is the lowercase form: that is what the Allowlist, every
// cache key, the poller's bookkeeping and the web routes hold. The GitHub casing stays on
// the data (`Item.repo`, `RepoItems.repo`) and is what the pages show.

/** GitHub owners: alphanumeric words joined by single hyphens, no leading/trailing one. */
const OWNER_SHAPE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
/** GitHub names: letters, digits, `.`, `_`, `-`; never a dot segment. */
const NAME_SHAPE = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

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

/**
 * The store's `{ repo, number }` for a route's `<owner>/<name>/<n>`, or null when it names no
 * Item: a write route refuses a bad path the same way before it asks GitHub anything.
 */
export function parseItemRef(owner: string, name: string, rawNumber: string): { repo: string; number: number } | null {
  const repo = parseRepo(`${owner}/${name}`)?.id;
  const number = /^[1-9]\d*$/.test(rawNumber) ? Number(rawNumber) : NaN;
  return repo === undefined || !Number.isSafeInteger(number) ? null : { repo, number };
}

/** `parseRepo` for callers with no other answer to a bad name than an error. */
export function requireRepo(text: string): RepoName {
  const parsed = parseRepo(text);
  if (parsed === null) throw new Error(`not an owner/name pair: ${JSON.stringify(text)}`);
  return parsed;
}

/** The identity of `text`; throws when it is not `owner/name`. */
export const repoId = (text: string): string => requireRepo(text).id;
