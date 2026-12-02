// An Agent Session, from the page: a verb in the Agent menu opens a confirm step, the confirm
// starts the run, and the chip beside the menu follows it until it ends, says what it did or why
// it stopped, and can be dismissed. The handler is delegated, so it also covers a header that
// streams in later. The server writes every word, including the route.

/** What the routes answer: where the Item's session stands. */
type Answer = { status: "running" | "done" | "failed" };

/** A confirm the server refused and the browser could not reach say the same thing: nothing ran. */
const FAILED = "Could not start the run";
/** A run takes minutes, so a modest poll is enough; a reload ends it either way. */
const EVERY_MS = 2000;

/** The route a run sits behind, or null when its dataset names none. */
function pathOf(node: HTMLElement): string | null {
  const path = node.dataset["agentSession"];
  return path ? path : null;
}

/** Where the run stands, or null when the server has no session to report. */
async function statusOf(path: string): Promise<string | null> {
  const response = await fetch(path);
  if (!response.ok) return null;
  return ((await response.json()) as Answer).status;
}

/** The Item paths this page follows already, so a second trigger does not poll them twice. */
const following = new Set<string>();

/** Follows the run until it is not running, then reads the page again to show what it did. */
async function follow(path: string): Promise<void> {
  if (following.has(path)) return;
  following.add(path);
  for (;;) {
    const status = await statusOf(path).catch(() => null);
    if (status !== "running") {
      location.reload();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
}

/** Puts the reason a run did not start in its confirm step, where the run's own words would go. */
function failed(button: HTMLButtonElement, message: string): void {
  button.disabled = false;
  const note = button.closest(".agent-confirm")?.querySelector<HTMLElement>(".agent-error") ?? null;
  if (note) note.textContent = message;
}

/** Confirm: the run starts. The page is read again, and the running chip is what follows it. */
async function start(button: HTMLButtonElement): Promise<void> {
  const path = pathOf(button);
  if (!path) return;
  button.disabled = true;
  try {
    const response = await fetch(path, { method: "POST" });
    if (!response.ok) {
      failed(button, (await response.text()) || FAILED);
      return;
    }
  } catch (error) {
    failed(button, error instanceof Error ? error.message : String(error));
    return;
  }
  location.reload();
}

/** Cancel: the confirm step closes and nothing was started. */
function close(button: HTMLButtonElement): void {
  const step = button.closest("details") as (Element & { open: boolean }) | null;
  if (step) step.open = false;
}

/** ✕: a finished run's chip goes, and so does its record. A run still going stays where it is. */
async function drop(button: HTMLButtonElement): Promise<void> {
  const chip = button.closest<HTMLElement>(".agent-chip");
  const path = chip ? pathOf(chip) : null;
  if (!chip || !path) return;
  const response = await fetch(path, { method: "DELETE" }).catch(() => null);
  if (response?.ok) chip.remove();
}

/**
 * Follows the runs the page was rendered in the middle of: a page opened or read again while a
 * session runs shows its chip running, and nothing else would start the poll.
 */
export function resumeAgentSessions(): void {
  for (const chip of document.querySelectorAll<HTMLElement>(".agent-chip.running[data-agent-session]")) {
    const path = pathOf(chip);
    if (path) void follow(path);
  }
}

export function installAgentSessions(): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const run = target?.closest<HTMLButtonElement>("button[data-agent-session]");
    if (run) {
      if (!run.disabled) void start(run);
      return;
    }
    const cancel = target?.closest<HTMLButtonElement>(".agent-cancel");
    if (cancel) {
      close(cancel);
      return;
    }
    const dismiss = target?.closest<HTMLButtonElement>("[data-agent-dismiss]");
    if (dismiss) void drop(dismiss);
  });
  // The script runs before the page body is parsed: the rendered state is read once it is.
  document.addEventListener("DOMContentLoaded", resumeAgentSessions);
}
