// Markdown for Item bodies and comments: GitHub renders it (so `#12`, task lists and tables
// look as on github.com), Forge View keeps the answer in memory by repository and body, points
// Item links at local pages, and falls back to plain text when GitHub cannot be reached.

import { html, raw, type SafeHtml } from "./html.ts";

/** Renders `text` to HTML in the context of `repo`. */
export type RenderMarkdown = (text: string, repo: string) => Promise<string>;

/**
 * Markdown for one body in one repository. `rendered` is the same body's answer when it is
 * already in hand, so a page can put it in place instead of streaming it in afterwards.
 */
export interface Markdown {
  (text: string, repo: string): Promise<SafeHtml>;
  rendered(text: string, repo: string): SafeHtml | null;
}

/** GitHub writes Item references as absolute github.com URLs; Forge View Items are local. */
const ITEM_URL = /href="https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)"/g;

const localLinks = (rendered: string): string =>
  rendered.replace(
    ITEM_URL,
    (_match, owner: string, name: string, number: string) =>
      `href="/item/${owner}/${name}/${number}" data-gh-item="${owner}/${name}#${number}"`,
  );

/**
 * A renderer with a process-lifetime cache. A failed render is not kept, so the next view
 * tries GitHub again; the plain-text fallback is never nothing. GitHub's rendered HTML is
 * sanitized by GitHub, so it is the one markup `raw` lets through unescaped.
 */
export function cachedMarkdown(render: RenderMarkdown): Markdown {
  /** Bodies GitHub has answered, and the ones it is answering now. */
  const known = new Map<string, SafeHtml>();
  const coming = new Map<string, Promise<SafeHtml>>();
  const key = (text: string, repo: string): string => `${repo.toLowerCase()}:${Bun.hash(text).toString(36)}:${text.length}`;

  const markdown = (text: string, repo: string): Promise<SafeHtml> => {
    const id = key(text, repo);
    const cached = known.get(id);
    if (cached) return Promise.resolve(cached);
    const inFlight = coming.get(id);
    if (inFlight) return inFlight;
    const rendered = render(text, repo)
      .then((rendered) => {
        const body = raw(localLinks(rendered));
        known.set(id, body);
        return body;
      })
      .catch(() => html`<pre class="body">${text}</pre>`)
      .finally(() => coming.delete(id));
    coming.set(id, rendered);
    return rendered;
  };
  return Object.assign(markdown, { rendered: (text: string, repo: string) => known.get(key(text, repo)) ?? null });
}
