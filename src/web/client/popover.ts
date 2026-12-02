// The header's <details> popovers — the checks list and the Agent menu — close on a click
// outside them or on Escape. Closing one also closes any <details> open inside it, so a
// confirm step never outlives the menu that holds it, and closing starts nothing.

/** Every popover the client dismisses: one selector, so the two cannot drift apart. */
const POPOVERS = "details.checks-pop[open], details.agent-menu[open]";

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

/** Closes a popover and every step open inside it, innermost first: no confirm stays behind. */
function close(pop: HTMLDetailsElement): void {
  for (const inner of pop.querySelectorAll<HTMLDetailsElement>("details[open]")) inner.open = false;
  pop.open = false;
}

export function installPopovers(): void {
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const pops = openPopovers();
    if (pops.length === 0) return;
    // A field outside the popovers owns its Escape: typing must not close a menu or take focus.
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
