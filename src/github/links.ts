// The one place that turns Item text into Links. Pure: no network, no state.

import type { Link, LinkTarget } from "./types.ts";

/** A Link may be written as `#12`, `owner/repo#12` or a full GitHub issue/pull URL. */
const REFERENCE =
  /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)|([\w.-]+)\/([\w.-]+)#(\d+)|#(\d+)/g;

const key = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

const isSelf = (repo: string, number: number, selfRepo: string, selfNumber: number): boolean =>
  number === selfNumber && repo.toLowerCase() === selfRepo.toLowerCase();

/**
 * Every Link written in `body`, deduplicated and without references to the Item itself.
 * A plain text scan on purpose: inbound Links are not searched for, and a body can only
 * link out to what its author typed.
 */
export function parseLinks(body: string, repo: string, selfNumber: number): LinkTarget[] {
  const found = new Map<string, LinkTarget>();
  for (const match of body.matchAll(REFERENCE)) {
    const [, urlOwner, urlRepo, urlNumber, shortOwner, shortRepo, shortNumber, bareNumber] = match;
    const targetRepo =
      urlOwner !== undefined && urlRepo !== undefined
        ? `${urlOwner}/${urlRepo}`
        : shortOwner !== undefined && shortRepo !== undefined
          ? `${shortOwner}/${shortRepo}`
          : repo;
    const number = Number(urlNumber ?? shortNumber ?? bareNumber);
    if (!Number.isInteger(number) || number <= 0) continue;
    if (isSelf(targetRepo, number, repo, selfNumber)) continue;
    found.set(key(targetRepo, number), { repo: targetRepo, number });
  }
  return [...found.values()];
}

/**
 * The Links of one Item: those written in its body plus the Closing Links GitHub recorded.
 * A target that is both is one Link, and the Closing Link wins.
 */
export function linksOf(
  body: string,
  repo: string,
  number: number,
  closing: LinkTarget[],
): Link[] {
  const links = new Map<string, Link>();
  for (const target of parseLinks(body, repo, number)) {
    links.set(key(target.repo, target.number), { ...target, closing: false });
  }
  for (const target of closing) {
    if (isSelf(target.repo, target.number, repo, number)) continue;
    links.set(key(target.repo, target.number), { ...target, closing: true });
  }
  return [...links.values()];
}
