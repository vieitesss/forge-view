// The header's checks popover is a <details>: Escape or a click outside closes it.

export function installChecksPopover(): void {
  const open = (): HTMLDetailsElement | null => document.querySelector<HTMLDetailsElement>("details.checks-pop[open]");
  document.addEventListener("keydown", (event) => {
    const pop = open();
    if (event.key !== "Escape" || !pop) return;
    pop.open = false;
    pop.querySelector("summary")?.focus();
  });
  document.addEventListener("click", (event) => {
    const pop = open();
    if (pop && event.target instanceof Node && !pop.contains(event.target)) pop.open = false;
  });
}
