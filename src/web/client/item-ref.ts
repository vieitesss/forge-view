// The Item reference the server writes into a data attribute (`owner/name#N`) and the delegated
// click handler that reads it, so a button module carries only what it does with the Item.

/** One Item's reference: the repository it lives in, and its number. */
export interface ItemRef {
  repo: string;
  number: number;
}

/**
 * Read an `owner/name#N` attribute. Null when the shape is wrong — no `#`, an empty repository, or
 * a number that is not a whole number — so no handler sends a request for a reference it cannot read.
 */
export function parseItemRef(text: string | undefined): ItemRef | null {
  const [repo, number] = (text ?? "").split("#");
  if (!repo || !number || !/^\d+$/.test(number)) return null;
  return { repo, number: Number(number) };
}

/** `updateBranch` → `button[data-update-branch]`, the attribute the server writes for it. */
const buttonSelector = (attribute: string): string =>
  `button[data-${attribute.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}]`;

/**
 * Delegated clicks for the buttons that carry an Item reference, one handler per data attribute. A
 * click goes to the first attribute whose button holds the target, and the handler gets that button
 * with the reference parsed off it. A disabled button, or one whose reference does not parse, does
 * nothing — as it did when each module read its own attribute.
 */
export function installItemRefClick(
  handlers: Record<string, (button: HTMLButtonElement, ref: ItemRef) => void | Promise<void>>,
): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    for (const [attribute, handle] of Object.entries(handlers)) {
      const button = target?.closest<HTMLButtonElement>(buttonSelector(attribute));
      if (!button) continue;
      if (button.disabled) return;
      const ref = parseItemRef(button.dataset[attribute]);
      if (ref) void handle(button, ref);
      return;
    }
  });
}
