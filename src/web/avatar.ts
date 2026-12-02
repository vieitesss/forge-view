// The one avatar, wherever a name would otherwise appear: GitHub serves a login's picture at
// github.com/<login>.png, so no cached data and no request joins the poller.

import { html, type SafeHtml } from "./html.ts";

/** A login's GitHub avatar in a 20px round slot; `alt` and `title` carry the name. */
export const avatar = (login: string): SafeHtml =>
  html`<img class="avatar" src="https://github.com/${encodeURIComponent(login)}.png?size=40" alt="${login}" title="${login}" loading="lazy" width="20" height="20">`;
