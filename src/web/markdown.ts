// Markdown for Item bodies and comments: GitHub renders it (so `#12`, task lists and tables
// look as on github.com), Forge View keeps the answer in memory by repository and body, points
// Item links at local pages, and falls back to plain text when GitHub cannot be reached.

import { esc } from "./layout.ts";

/** Renders `text` to HTML in the context of `repo`. */
export type RenderMarkdown = (text: string, repo: string) => Promise<string>;

/** GitHub writes Item references as absolute github.com URLs; Forge View Items are local. */
const ITEM_URL = /href="https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)"/g;

const localLinks = (html: string): string =>
  html.replace(
    ITEM_URL,
    (_match, owner: string, name: string, number: string) =>
      `href="/item/${owner}/${name}/${number}" data-gh-item="${owner}/${name}#${number}"`,
  );

/**
 * A renderer with a process-lifetime cache. A failed render is not kept, so the next view
 * tries GitHub again; the plain-text fallback is never nothing.
 */
export function cachedMarkdown(render: RenderMarkdown): (text: string, repo: string) => Promise<string> {
  const cache = new Map<string, Promise<string>>();
  return (text, repo) => {
    const key = `${repo.toLowerCase()}:${Bun.hash(text).toString(36)}:${text.length}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const rendered = render(text, repo)
      .then(localLinks)
      .catch(() => {
        cache.delete(key);
        return `<pre class="body">${esc(text)}</pre>`;
      });
    cache.set(key, rendered);
    return rendered;
  };
}
