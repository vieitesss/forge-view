// GitHub-flavoured Markdown for bodies and comments, rendered by GitHub itself through
// `gh api markdown` (no new dependency). Cached per body hash: the same body in the same
// Repository is rendered once per process.

import { ghMarkdown } from "./gh.ts";
import { esc } from "./html.ts";

const cache = new Map<string, Promise<string>>();

/** GitHub writes Item references as absolute github.com URLs; Forge View Items are local. */
const ITEM_URL = /href="https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)"/g;

function localLinks(html: string): string {
  return html.replace(
    ITEM_URL,
    (_match, owner: string, repo: string, number: string) =>
      `href="/item/${owner}/${repo}/${number}" data-gh-item="${owner}/${repo}#${number}"`,
  );
}

/** Rendered Markdown for `body` in `repo`; falls back to the plain text, never to nothing. */
export function markdownHtml(body: string, repo: string): Promise<string> {
  const key = `${repo.toLowerCase()}:${Bun.hash(body).toString(36)}:${body.length}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const rendered = ghMarkdown(body, repo)
    .then(localLinks)
    .catch(() => `<pre class="body">${esc(body)}</pre>`);
  cache.set(key, rendered);
  return rendered;
}
