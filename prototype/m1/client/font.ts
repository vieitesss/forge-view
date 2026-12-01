// Font switch: the owner picks the pair, the choice survives a reload.
// The inline script in <head> applies `data-font` before first paint, so there is no flash.

const CHOICES = ["geist", "system", "inter", "plex"] as const;
const DEFAULT = "geist";
const KEY = "forge-font";

function apply(choice: string): void {
  const value = (CHOICES as readonly string[]).includes(choice) ? choice : DEFAULT;
  document.documentElement.dataset["font"] = value;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#font-switch [data-font-choice]")) {
    button.classList.toggle("active", button.dataset["fontChoice"] === value);
  }
}

export function installFontSwitch(): void {
  let stored = DEFAULT;
  try {
    stored = localStorage.getItem(KEY) ?? DEFAULT;
  } catch {
    // private mode: keep the default for this page load
  }
  apply(stored);
  for (const button of document.querySelectorAll<HTMLButtonElement>("#font-switch [data-font-choice]")) {
    button.addEventListener("click", () => {
      const choice = button.dataset["fontChoice"] ?? DEFAULT;
      apply(choice);
      try {
        localStorage.setItem(KEY, choice);
      } catch {
        // private mode: the switch still works for this page load
      }
    });
  }
}
