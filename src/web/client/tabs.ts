// Item page tabs. The active tab is the URL hash, mirrored on <html data-tab> so CSS shows
// the right pane. The tabs arrive with the page (or replace a skeleton while streaming), so
// the choice is made again whenever they appear.

const hasTab = (name: string | undefined): boolean => Boolean(document.querySelector(`.tab[data-tab="${name}"]`));

function setTab(tab: string): void {
  document.documentElement.dataset["tab"] = tab;
}

/** The hashed tab; an unknown hash (a Markdown anchor, say) keeps the current tab, else the first. */
export function syncTab(): void {
  const hashed = location.hash.slice(1);
  if (hasTab(hashed)) return setTab(hashed);
  if (hasTab(document.documentElement.dataset["tab"])) return;
  const first = document.querySelector<HTMLElement>(".tab")?.dataset["tab"];
  if (first) setTab(first);
}

export function installTabs(): void {
  document.addEventListener("DOMContentLoaded", syncTab);
  window.addEventListener("hashchange", () => {
    syncTab();
    window.scrollTo(0, 0);
  });
}
