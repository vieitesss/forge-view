// Item page tabs. The active tab is the URL hash, mirrored on <html data-tab> so CSS shows
// the right pane. The tabs arrive with the page (or replace a skeleton while streaming), so
// the choice is made again whenever they appear.

// Compared against the names, never put in a selector: a hash may hold any character.
const tabNames = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>(".tab"), (el) => el.dataset["tab"] ?? "");

function setTab(tab: string): void {
  document.documentElement.dataset["tab"] = tab;
}

/** The hashed tab; an unknown hash (a Markdown anchor, say) keeps the current tab, else the first. */
export function syncTab(): void {
  const names = tabNames();
  const hashed = location.hash.slice(1);
  if (names.includes(hashed)) return setTab(hashed);
  if (names.includes(document.documentElement.dataset["tab"] ?? "")) return;
  const first = names[0];
  if (first) setTab(first);
}

export function installTabs(): void {
  document.addEventListener("DOMContentLoaded", syncTab);
  window.addEventListener("hashchange", () => {
    syncTab();
    window.scrollTo(0, 0);
  });
}
