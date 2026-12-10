// Sidebar: the collapse button leaves a narrow rail, and the choice survives a reload.
// The inline script in <head> applies `data-sidebar` before first paint, so there is no flash.

/** The window width under which the rail is drawn collapsed until this view opens it: a phone has
 *  no width to spare for 232px of navigation. The <head> bootstrap asks the same question. */
export const NARROW = "(max-width: 700px)";

const KEY = "forge-sidebar";

const collapsed = (): boolean => document.documentElement.dataset["sidebar"] === "collapsed";

const setCollapsed = (value: boolean): void => {
  if (value) document.documentElement.dataset["sidebar"] = "collapsed";
  else delete document.documentElement.dataset["sidebar"];
};

/** The owner's stored choice; nothing when the storage cannot be read, as in private mode. */
const stored = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};

export function installSidebar(): void {
  const toggle = document.getElementById("sidebar-toggle");
  if (!toggle) return;
  const narrow = matchMedia(NARROW);
  // The owner opened the rail in this narrow view: the width alone does not close it again.
  let opened = false;
  const sync = (): void => {
    toggle.setAttribute("aria-expanded", String(!collapsed()));
    toggle.setAttribute("aria-label", collapsed() ? "Expand sidebar" : "Collapse sidebar");
  };
  // A narrow window collapses the rail on its own; widening gives back the stored choice.
  const fit = (): void => {
    if (!narrow.matches) setCollapsed(stored() === "collapsed");
    else if (!opened) setCollapsed(true);
    sync();
  };
  narrow.addEventListener("change", fit);
  fit();
  toggle.addEventListener("click", () => {
    setCollapsed(!collapsed());
    opened = narrow.matches && !collapsed();
    try {
      localStorage.setItem(KEY, collapsed() ? "collapsed" : "open");
    } catch {
      // private mode: the toggle still works for this page load
    }
    sync();
  });
}
