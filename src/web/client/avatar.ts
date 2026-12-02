// The client's copy of the one avatar (src/web/avatar.ts), plus the one job only the browser can do:
// a login GitHub has no picture for (github-actions 404s) shows its name in the same slot.

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

/** A login's GitHub avatar in a 20px round slot; `alt` and `title` carry the name. */
export const avatarMarkup = (login: string): string =>
  `<img class="avatar" src="https://github.com/${esc(encodeURIComponent(login))}.png?size=40" alt="${esc(login)}" title="${esc(login)}" loading="lazy" width="20" height="20">`;

/** The name in an avatar's place, for a login GitHub has no picture for. */
export const avatarName = (login: string): string =>
  `<span class="avatar-name" title="${esc(login)}">${esc(login)}</span>`;

/** An author slot: the avatar, or ghost text when the Item has no author. */
export const authorMarkup = (login: string | null): string => (login ? avatarMarkup(login) : "ghost");

/**
 * Swap every broken avatar for the name. `error` does not bubble, so the listener captures it;
 * the script runs before the page body, so no avatar errors before it is installed.
 */
export function installAvatarFallback(): void {
  document.addEventListener(
    "error",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.classList?.contains("avatar")) return;
      target.outerHTML = avatarName((target as HTMLImageElement).alt);
    },
    true,
  );
}
