// Item page tabs, and the Repo page's Open / Closed list. The active tab is the URL hash,
// mirrored on <html data-tab> so CSS shows the right pane; a `-closed` suffix (`#prs-closed`)
// also picks the closed list, mirrored on <html data-list>. The tabs arrive with the page (or
// replace a skeleton while streaming), so the choice is made again whenever they appear.

// Compared against the names, never put in a selector: a hash may hold any character.
const tabNames = (): string[] =>
  Array.from(document.querySelectorAll<HTMLElement>(".tab"), (el) => el.dataset["tab"] ?? "");

function setTab(tab: string): void {
  document.documentElement.dataset["tab"] = tab;
}

/** The hash's tab name, and whether it asks for the closed list: `#prs-closed` is `prs`, closed. */
const hashed = (hash: string): { tab: string; closed: boolean } => {
  const name = hash.slice(1);
  const suffix = "-closed";
  return name.endsWith(suffix) ? { tab: name.slice(0, -suffix.length), closed: true } : { tab: name, closed: false };
};

/** The hashed tab; an unknown hash (a Markdown anchor, say) keeps the current tab, else the first. */
export function syncTab(): void {
  const names = tabNames();
  // No hash is the default state: the first tab, and the list that tab starts on (Open).
  const chosen = location.hash === "" ? { tab: names[0] ?? "", closed: false } : hashed(location.hash);
  if (names.includes(chosen.tab)) {
    setTab(chosen.tab);
    document.documentElement.dataset["list"] = chosen.closed ? "closed" : "open";
    return;
  }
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
