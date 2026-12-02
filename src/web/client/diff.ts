// Diff view switch: Stacked or Split. `data-diff-view` on <html> picks the rendering (CSS) and
// is set before first paint by the inline script in <head>. The click handler is delegated, so
// it also works when the Diff pane arrives after this script ran.

const KEY = "forge-diff-view";

export function installDiffView(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("[data-diff-view]");
    if (!button) return;
    const split = button.dataset["diffView"] === "split";
    if (split) document.documentElement.dataset["diffView"] = "split";
    else delete document.documentElement.dataset["diffView"];
    try {
      localStorage.setItem(KEY, split ? "split" : "stacked");
    } catch {
      // private mode: the switch still works for this page load
    }
  });
}
