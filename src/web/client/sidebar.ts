// Sidebar: the collapse button leaves a narrow rail, and the choice survives a reload.
// The inline script in <head> applies `data-sidebar` before first paint, so there is no flash.

const KEY = "forge-sidebar";

const isCollapsed = (): boolean => document.documentElement.dataset["sidebar"] === "collapsed";

export function installSidebar(): void {
  const toggle = document.getElementById("sidebar-toggle");
  if (!toggle) return;
  const sync = (): void => {
    toggle.setAttribute("aria-expanded", String(!isCollapsed()));
    toggle.setAttribute("aria-label", isCollapsed() ? "Expand sidebar" : "Collapse sidebar");
  };
  sync();
  toggle.addEventListener("click", () => {
    if (isCollapsed()) delete document.documentElement.dataset["sidebar"];
    else document.documentElement.dataset["sidebar"] = "collapsed";
    try {
      localStorage.setItem(KEY, isCollapsed() ? "collapsed" : "open");
    } catch {
      // private mode: the toggle still works for this page load
    }
    sync();
  });
}
