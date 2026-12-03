// Copilot's icon: one click asks for a balanced review, with no confirmation step. The
// handler is delegated, so it also covers rows that arrive with a streamed section.

import { showToast } from "./toast.ts";

/** What the route answers: GitHub's 409 is `already-pending`, anything else a refusal. */
type Answer = { status: "requested" | "already-pending" } | { status: "error"; message?: string };

const PENDING_TITLE = "Copilot: review pending";
const REQUESTING_TITLE = "Copilot: requesting review…";
const FAILED_TITLE = "Could not request a Copilot review";

/** The pending look: muted and pulsing, and the button waits for the answer. */
function pending(button: HTMLButtonElement, title: string): void {
  button.className = "copilot pending";
  button.disabled = true;
  button.title = title;
  button.setAttribute("aria-label", title);
}

async function request(button: HTMLButtonElement): Promise<void> {
  const [repo, number] = (button.dataset["copilot"] ?? "").split("#");
  if (!repo || !number) return;
  const className = button.className;
  pending(button, REQUESTING_TITLE);

  let answer: Answer;
  try {
    const response = await fetch(`/api/copilot-review/${repo}/${number}`, { method: "POST" });
    answer = (await response.json()) as Answer;
  } catch (error) {
    answer = { status: "error", message: error instanceof Error ? error.message : String(error) };
  }

  if (answer.status !== "error") {
    pending(button, PENDING_TITLE);
    return;
  }
  // Put the button back, say what went wrong on the page, and keep the title saying it too.
  const message = answer.message || FAILED_TITLE;
  button.className = className;
  button.disabled = false;
  button.title = message;
  button.setAttribute("aria-label", message);
  showToast(message);
}

export function installCopilot(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-copilot]");
    if (!button || button.disabled) return;
    void request(button);
  });
}
