// The one place that says what a repository is called. GitHub's `owner/name` is
// case-insensitive, so identity is the lowercase form: that is what the Allowlist, every
// cache key, the poller's bookkeeping and the web routes hold. The GitHub casing stays on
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

/**
 * The Item a piece of text names: `owner/name#123`, the ownerless `name#123` Search narrows a
 * repository by, or a pasted GitHub issue or PR URL. `repo` is folded like every identity, and
 * carries no owner in the ownerless form. The number is whatever was written, because only the
 * caller knows the numbers it can ask for (a Search row, a page, a cache key). Null for any other
 * text.
 */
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
