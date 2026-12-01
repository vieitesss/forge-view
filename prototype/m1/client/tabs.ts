// Item page tabs. The active tab is the URL hash, mirrored on <html data-tab> so CSS shows
// the right pane from the first paint, while sections are still streaming in.

/** The tabs the page has: Item pages have Overview/History/Diff, Repo pages Pull requests/Issues. */
const hasTab = (name: string | undefined): boolean => Boolean(document.querySelector(`.tab[data-tab="${name}"]`));

function setTab(tab: string): void {
  const root = document.documentElement;
  if (root.dataset["tab"] === tab) return;
  root.dataset["tab"] = tab;
  // The graph measures itself, and cannot while its pane is hidden.
  window.dispatchEvent(new Event("resize"));
}

/** The hashed tab; an unknown hash (a Markdown anchor, say) keeps the current tab. */
function showHashed(): void {
  const name = location.hash.slice(1);
  if (hasTab(name)) setTab(name);
}

/** Once the page knows which tabs exist (an issue has no Diff), fall back if the shown one is gone. */
export function showTab(): void {
  if (!hasTab(document.documentElement.dataset["tab"])) setFirstTab();
}

function setFirstTab(): void {
  const first = document.querySelector<HTMLElement>(".tab")?.dataset["tab"];
  if (first) setTab(first);
}

export function installTabs(): void {
  setFirstTab();
  showHashed();
  window.addEventListener("hashchange", () => {
    showHashed();
    window.scrollTo(0, 0);
  });
}
