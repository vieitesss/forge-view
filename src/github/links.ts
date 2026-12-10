// The one place that turns Item text into Links. Pure: no network, no state.

import { foldRepo } from "../repo-id.ts";
import type { Item, Link, LinkKind, LinkTarget } from "./types.ts";

/**
 * One linear pass over a body: a fenced block, an inline code span and a URL are consumed
 * whole, so nothing written inside them is read as a reference. Bodies are arbitrary user
 * text, so every character is visited a constant number of times — a long unbroken token
 * (base64, a minified stack trace) must not cost more than its length.
 *
 * A reference starts at a boundary: the start of the body, whitespace, opening punctuation
 * or the tail of an `owner/repo` prefix. It ends at one too — not glued to a word, `;` or
 * `:` — which is what keeps a value such as `color: #123456;` out of the Links.
 */
const SCAN =
  /```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>()\[\]"']+|(?:^|[\s([{<*_"']|[\w.-])#(\d+)(?![\w;:])/g;

/**
 * A GitHub issue or PR URL, read from its start. Only github.com, and only those two paths; any
 * path, query or fragment after the number is left out of the match. The Search picker reads a
 * pasted one as the reference it names, so both places share this pattern.
 */
export const GITHUB_URL = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)(?!\w)/;

const NAME = /[\w.-]/;

const key = (repo: string, number: number): string => `${foldRepo(repo)}#${number}`;

const isSelf = (repo: string, number: number, selfRepo: string, selfNumber: number): boolean =>
  number === selfNumber && foldRepo(repo) === foldRepo(selfRepo);

/** The run of name characters and slashes ending right before `#`; "" when `#` starts a word. */
function wordBefore(body: string, hash: number, work?: ScanWork): string {
  let start = hash;
  while (start > 0 && (NAME.test(body[start - 1] ?? "") || body[start - 1] === "/")) {
    start--;
    if (work !== undefined) work.walked += 1;
  }
  return body.slice(start, hash);
}

/** `owner/name` and nothing else: a `/`-joined token with an empty or extra segment is not one. */
function isRepo(word: string): boolean {
  const parts = word.split("/");
  return parts.length === 2 && parts.every((part) => part !== "");
}

/**
 * What a scan walked, when the caller asks: `walked` is the characters a `wordBefore` read back over,
 * so a test counts the work instead of timing it. A caller that does not count passes nothing.
 */
export interface ScanWork {
  walked: number;
}

/**
 * Every Link written in `body`, deduplicated and without references to the Item itself.
 * A plain text scan on purpose: inbound Links are not searched for, and a body can only
 * link out to what its author typed.
 */
export function parseLinks(body: string, repo: string, selfNumber: number, work?: ScanWork): LinkTarget[] {
  const found = new Map<string, LinkTarget>();
  const add = (targetRepo: string, number: number): void => {
    if (!Number.isInteger(number) || number <= 0) return;
    if (isSelf(targetRepo, number, repo, selfNumber)) return;
    found.set(key(targetRepo, number), { repo: targetRepo, number });
  };

  for (const match of body.matchAll(SCAN)) {
    const [text, digits] = match;
    if (text.startsWith("http")) {
      const url = GITHUB_URL.exec(text);
      if (url?.[1] !== undefined && url[2] !== undefined && url[3] !== undefined) {
        add(`${url[1]}/${url[2]}`, Number(url[3]));
      }
      continue;
    }
    if (digits === undefined) continue;
    const word = wordBefore(body, (match.index ?? 0) + text.indexOf("#"), work);
    // A bare `#12`, an `owner/repo#12`, or a token that is neither a repository of its own
    // (`foo#12`) nor one written in full (`host/owner/repo#12`), which is dropped.
    if (word === "") add(repo, Number(digits));
    else if (isRepo(word)) add(word, Number(digits));
  }
  return [...found.values()];
}

/**
 * The Links GitHub recorded about one Item, which its text cannot show: the Closing Links of a
 * pull request, the sub-issues of an issue and its parent.
 */
export interface RecordedLinks {
  closing: LinkTarget[];
  subIssues: LinkTarget[];
  parent: LinkTarget | null;
}

/**
 * How strong a Link is, where one target is several at once: a Closing Link beats a sub-issue
 * relation, which beats a plain mention. The strongest names the pair, here and in the graph.
 */
export const LINK_STRENGTH: Record<LinkKind, number> = { closing: 3, "sub-issue": 2, parent: 2, mention: 0 };

/** Add a Link, or strengthen the one already there: a weaker relation never downgrades it. */
function put(links: Map<string, Link>, self: LinkTarget, target: LinkTarget, kind: LinkKind): void {
  if (isSelf(target.repo, target.number, self.repo, self.number)) return;
  const id = key(target.repo, target.number);
  const existing = links.get(id);
  if (existing !== undefined && LINK_STRENGTH[existing.kind] >= LINK_STRENGTH[kind]) return;
  links.set(id, { ...target, kind });
}

/**
 * The Links of one Item: those written in its body plus the ones GitHub recorded.
 * A target that is several of them is one Link, and the strongest relation wins.
 */
export function linksOf(
  body: string,
  repo: string,
  number: number,
  recorded: RecordedLinks,
): Link[] {
  const links = new Map<string, Link>();
  const self = { repo, number };
  for (const target of parseLinks(body, repo, number)) put(links, self, target, "mention");
  for (const target of recorded.closing) put(links, self, target, "closing");
  for (const target of recorded.subIssues) put(links, self, target, "sub-issue");
  if (recorded.parent !== null) put(links, self, recorded.parent, "parent");
  return [...links.values()];
}

/**
 * Those Links plus every reference written in one of `texts` (an Item's comments) that is not
 * already there: a Link only a comment writes merely mentions, and a comment never downgrades
 * a stronger Link.
 */
export function withTextLinks(links: Link[], texts: string[], repo: string, number: number): Link[] {
  const all = new Map<string, Link>();
  const self = { repo, number };
  for (const link of links) all.set(key(link.repo, link.number), link);
  for (const text of texts) {
    for (const target of parseLinks(text, repo, number)) put(all, self, target, "mention");
  }
  return [...all.values()];
}

/** One Link as a reader of an Item sees it: the Item it names, how it reads from there, and whose
 * Link it is. */
export interface LinkRow extends Link {
  /** Whether the Item in hand records this Link, rather than another Item naming it. */
  own: boolean;
}

/**
 * Every Link an Item has, seen from that Item: its own Links, then the ones another Item records
 * pointing at it, one row per Item the Links name. Two Items that record the same Link are one
 * row, in the stronger of the two kinds, and the Item's own Link wins a tie. A Link to the Item
 * itself is no row: the page already is that Item.
 */
export function linkRows(item: Item, incoming: readonly Item[]): LinkRow[] {
  const rows = new Map<string, LinkRow>();
  const add = (target: LinkTarget, kind: LinkKind, own: boolean): void => {
    if (isSelf(target.repo, target.number, item.repo, item.number)) return;
    const id = key(target.repo, target.number);
    const existing = rows.get(id);
    // An Item's own Links come first, so a tie keeps the row its own side records.
    if (existing !== undefined && LINK_STRENGTH[existing.kind] >= LINK_STRENGTH[kind]) return;
    rows.set(id, { ...target, kind, own });
  };
  for (const link of item.links) add(link, link.kind, true);
  for (const from of incoming) {
    // The Link that points here, as the Item holding it records it.
    const at = from.links.find((link) => isSelf(link.repo, link.number, item.repo, item.number));
    if (at !== undefined) add(from, at.kind, false);
  }
  return [...rows.values()];
}
