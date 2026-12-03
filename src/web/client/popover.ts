// The header's <details> popovers — the checks list — close on a click outside them or on Escape.
// Closing one starts nothing, and Escape belongs to the text being edited in a field of its own.

/** Every popover the client dismisses. */
const POPOVERS = "details.checks-pop[open]";

/** The open popovers on the page; a closed one is not the client's to close. */
const openPopovers = (): HTMLDetailsElement[] => [...document.querySelectorAll<HTMLDetailsElement>(POPOVERS)];

/** The fields where Escape belongs to the text being edited, not to the header. */
const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Whether Escape was typed into a field the user is editing, which keeps its own Escape. */
const editing = (target: unknown): target is Node => {
  if (!(target instanceof Node)) return false;
  const field = target as Node & { tagName?: string; isContentEditable?: boolean };
  return field.isContentEditable === true || FIELDS.has((field.tagName ?? "").toUpperCase());
};

/** Closes a popover: the page has one open thing at a time, and this is it. */
function close(pop: HTMLDetailsElement): void {
  pop.open = false;
}

export function installPopovers(): void {
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const pops = openPopovers();
    if (pops.length === 0) return;
    // A field outside the popover owns its Escape: typing must not close it or take focus.
    const target = event.target;
    if (editing(target) && !pops.some((pop) => pop.contains(target))) return;
    for (const pop of pops) close(pop);
    pops[0]?.querySelector("summary")?.focus();
  });
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    for (const pop of openPopovers()) {
      if (!pop.contains(target)) close(pop);
    }
  });
}
