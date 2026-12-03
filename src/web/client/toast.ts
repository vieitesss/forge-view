// The app's one toast: a line at the window's foot saying what the last action did, gone in two
// seconds. Anything that has to say something without taking focus says it here.

/** How long the toast stays: long enough to read a URL, short enough to be out of the way. */
const TOAST_MS = 2000;

/** The timer hiding the toast on screen: one toast, so one timer, whoever asked for it. */
let hiding: ReturnType<typeof setTimeout> | null = null;

/**
 * Show `message`, with `url` as the code that follows it when there is one. `role="status"` so it is
 * announced without taking focus; a second toast replaces the first instead of stacking on it.
 */
export function showToast(message: string, url?: string | null): void {
  const existing = document.getElementById("toast");
  const shown = existing ?? document.createElement("div");
  shown.textContent = message; // replaces the last toast's text and its URL
  if (url) {
    const code = document.createElement("code");
    code.textContent = url;
    shown.append(code);
  }
  if (!existing) {
    shown.setAttribute("id", "toast");
    shown.setAttribute("role", "status");
    document.body.append(shown);
  }
  if (hiding) clearTimeout(hiding);
  hiding = setTimeout(() => shown.remove(), TOAST_MS);
}
