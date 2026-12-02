// The Implement verb, from the page: the confirm step says where the manager will open, one POST
// opens it there, and the step is then one short line. Nothing is followed and nothing is kept —
// the terminal owns the work from that point on.

/** What the route answers: the Rex session the manager opened in. */
type Opened = { label: string };

/** A confirm the server refused and a browser that could not reach it say the same thing: nothing opened. */
const FAILED = "Could not open it in Rex";

/** Puts the reason nothing opened in the confirm step, where the run's own words would go. */
function failed(button: HTMLButtonElement, message: string): void {
  button.disabled = false;
  const note = button.closest(".agent-confirm")?.querySelector<HTMLElement>(".agent-error") ?? null;
  if (note) note.textContent = message;
}

/** The step's one line: where the manager opened, in place of the words and buttons that opened it. */
function opened(button: HTMLButtonElement, label: string): void {
  const line = document.createElement("span");
  line.className = "implement-opened";
  line.setAttribute("role", "status");
  line.textContent = `Opened in Rex: ${label}`;
  button.closest(".agent-confirm")?.replaceChildren(line);
}

/** Confirm: the manager opens in Rex, and the page says which session holds it. */
async function open(button: HTMLButtonElement): Promise<void> {
  const path = button.dataset["implement"];
  if (!path) return;
  button.disabled = true;
  let label: string;
  try {
    const response = await fetch(path, { method: "POST" });
    if (!response.ok) {
      failed(button, (await response.text()) || FAILED);
      return;
    }
    label = ((await response.json()) as Opened).label;
  } catch (error) {
    failed(button, error instanceof Error ? error.message : String(error));
    return;
  }
  opened(button, label);
}

export function installImplement(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-implement]");
    if (button && !button.disabled) void open(button);
  });
}
