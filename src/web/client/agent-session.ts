// An Agent Session's button: one click starts the run, then the page follows it until it ends,
// and reads the page again so the server's render of the result replaces it. Every kind of run
// reaches it the same way — the server writes the route and the running words into the button.
// The handler is delegated, so it also covers a header that streams in later.

/** What the routes answer: where the Item's session stands. */
type Answer = { status: "running" | "done" | "failed" };

/** A run's words while it runs come from the server, which owns every other word too. */
const RUNNING_FALLBACK = "Running…";
const FAILED = "Could not start the run";
/** A run takes minutes, so a modest poll is enough; a reload ends it either way. */
const EVERY_MS = 2000;

/** The route this button's Item runs and follows, or null when its dataset names none. */
function pathOf(button: HTMLButtonElement): string | null {
  const path = button.dataset["agentSession"];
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

/** Puts the button back with the reason it did not start, inline where the result would go. */
function failed(button: HTMLButtonElement, note: HTMLElement | null, label: string, message: string): void {
  button.disabled = false;
  button.textContent = label;
  if (!note) return;
  note.textContent = message;
  note.className = "agent-session-status failed";
}

async function update(button: HTMLButtonElement): Promise<void> {
  const path = pathOf(button);
  if (!path) return;
  const note = button.closest(".agent-session")?.querySelector<HTMLElement>(".agent-session-status") ?? null;
  // The idle label is the server's render: a run that never starts puts back its own words.
  const label = button.textContent ?? "";
  button.disabled = true;
  button.textContent = button.dataset["agentRunning"] ?? RUNNING_FALLBACK;
  if (note) {
    note.textContent = "";
    note.className = "agent-session-status";
  }

  try {
    const response = await fetch(path, { method: "POST" });
    if (!response.ok) {
      failed(button, note, label, (await response.text()) || FAILED);
      return;
    }
  } catch (error) {
    failed(button, note, label, error instanceof Error ? error.message : String(error));
    return;
  }

  // The run's own page state only exists once it has finished: ask until it is not running.
  void follow(path);
}

/**
 * Follows the run the page was rendered in the middle of: a page opened or read again while a
 * session runs shows the button disabled, and nothing else would start the poll.
 */
export function resumeAgentSessions(): void {
  const running = document.querySelector<HTMLButtonElement>("button[data-agent-session][disabled]");
  const path = running ? pathOf(running) : null;
  if (path) void follow(path);
}

export function installAgentSessions(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-agent-session]");
    if (!button || button.disabled) return;
    void update(button);
  });
  // The script runs before the page body is parsed: the rendered state is read once it is.
  document.addEventListener("DOMContentLoaded", resumeAgentSessions);
}
