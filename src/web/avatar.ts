// The one avatar, wherever a name would otherwise appear: GitHub serves a login's picture at
// github.com/<login>.png, so no cached data and no request joins the poller.

import { esc } from "./layout.ts";

/** A login's GitHub avatar in a 20px round slot; `alt` and `title` carry the name. */
export const avatar = (login: string): string =>
  `<img class="avatar" src="https://github.com/${esc(encodeURIComponent(login))}.png?size=40" alt="${esc(login)}" title="${esc(login)}" loading="lazy" width="20" height="20">`;
