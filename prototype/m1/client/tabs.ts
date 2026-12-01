// Item page tabs. The active tab is the URL hash, mirrored on <html data-tab> so CSS shows
// the right pane from the first paint, while sections are still streaming in.

const TABS = ["overview", "history", "diff"];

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
  if (TABS.includes(name)) setTab(name);
}

/** Once the page knows which tabs exist (an issue has no Diff), fall back if the shown one is gone. */
export function showTab(): void {
  const tab = document.documentElement.dataset["tab"];
  if (!document.querySelector(`.tab[data-tab="${tab}"]`)) setTab("overview");
}

export function installTabs(): void {
  document.documentElement.dataset["tab"] = "overview";
  showHashed();
  window.addEventListener("hashchange", () => {
    showHashed();
    window.scrollTo(0, 0);
  });
}
