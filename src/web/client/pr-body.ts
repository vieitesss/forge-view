// The Update PR body button: one click starts the Agent Session, then the page follows the run
// until it ends, and reads the page again so the server's render of the result replaces it.
// The handler is delegated, so it also covers a header that streams in later.

/** What the routes answer: where the Item's session stands. */
type Answer = { status: "running" | "done" | "failed" };

const LABEL = "Update PR body";
const RUNNING = "Updating PR body…";
const FAILED = "Could not update the PR body";
/** A run takes minutes, so a modest poll is enough; a reload ends it either way. */
const EVERY_MS = 2000;

/** Where the run stands, or null when the server has no session to report. */
async function statusOf(path: string): Promise<string | null> {
  const response = await fetch(path);
  if (!response.ok) return null;
  return ((await response.json()) as Answer).status;
}

/** Puts the button back with the reason it did not start, inline where the result would go. */
function failed(button: HTMLButtonElement, note: HTMLElement | null, message: string): void {
  button.disabled = false;
  button.textContent = LABEL;
  if (!note) return;
  note.textContent = message;
  note.className = "pr-body-status failed";
}

async function update(button: HTMLButtonElement): Promise<void> {
  const [repo, number] = (button.dataset["prBody"] ?? "").split("#");
  if (!repo || !number) return;
  const path = `/api/agent/pr-body/${repo}/${number}`;
  const note = button.closest(".pr-body")?.querySelector<HTMLElement>(".pr-body-status") ?? null;
  button.disabled = true;
  button.textContent = RUNNING;
  if (note) {
    note.textContent = "";
    note.className = "pr-body-status";
  }

  try {
    const response = await fetch(path, { method: "POST" });
    if (!response.ok) {
      failed(button, note, (await response.text()) || FAILED);
      return;
    }
  } catch (error) {
    failed(button, note, error instanceof Error ? error.message : String(error));
    return;
  }

  // The run's own page state only exists once it has finished: ask until it is not running.
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    const status = await statusOf(path).catch(() => null);
    if (status !== "running") {
      location.reload();
      return;
    }
  }
}

export function installPrBody(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-pr-body]");
    if (!button || button.disabled) return;
    void update(button);
  });
}
