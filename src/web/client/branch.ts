// The Update branch button: one click merges the base branch in, with no confirmation step.
// The handler is delegated, so it also covers a header that streams in later.

/** What the route answers: what happened, or why GitHub would not do it. */
type Answer = { status: "updated" } | { status: "conflict" | "forbidden" | "error"; message?: string };

const FAILED_NOTE = "Could not update the branch";

async function update(button: HTMLButtonElement): Promise<void> {
  const [repo, number] = (button.dataset["updateBranch"] ?? "").split("#");
  if (!repo || !number) return;
  const note = button.parentElement?.querySelector<HTMLElement>(".branch-error") ?? null;
  button.disabled = true;
  if (note) note.textContent = "";

  let answer: Answer;
  try {
    const response = await fetch(`/api/update-branch/${repo}/${number}`, { method: "POST" });
    answer = (await response.json()) as Answer;
  } catch (error) {
    answer = { status: "error", message: error instanceof Error ? error.message : String(error) };
  }

  // The branch moved, so the page holds the state from before the click: read it again.
  if (answer.status === "updated") {
    location.reload();
    return;
  }
  button.disabled = false;
  if (note) note.textContent = answer.message || FAILED_NOTE;
}

export function installUpdateBranch(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-update-branch]");
    if (!button || button.disabled) return;
    void update(button);
  });
}
