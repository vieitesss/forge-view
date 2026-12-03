// An Agent Session, from the page: its turn in the Thread shows the run going, so the page follows
// it until it ends and then reads the Agent Panel again to show what the run did. A finished run's
// turn carries the ✕ that dismisses it, and its record with it. The handler is delegated, so it
// also covers a Thread that streams in later. The server writes every word, including the route.

import { refreshAgentPanel } from "./thread.ts";

/** What the routes answer: where the Item's session stands. */
type Answer = { status: "running" | "done" | "failed" };

/** A run takes minutes, so a modest poll is enough; a reload ends it either way. */
const EVERY_MS = 2000;

/** The route a run sits behind, or null when its turn's dataset names none. */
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

/** Follows the run until it is not running, then swaps in the panel that shows what it did. */
async function follow(path: string): Promise<void> {
  if (following.has(path)) return;
  following.add(path);
  for (;;) {
    const status = await statusOf(path).catch(() => null);
    if (status !== "running") {
      // The run may have ended, and a swap the server refused is not the end of this loop: it keeps
      // asking at the same interval. The path leaves the set first, so a second run on it is followed.
      following.delete(path);
      if (await refreshAgentPanel()) return;
      following.add(path);
    }
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
}

/**
 * The Agent buttons' dots after a dismissal: a run's dot says what the runs below it are doing, so
 * once the last one of its tone is gone its words go too. A Thread's own dot is the Thread's state,
 * never a run's, so it keeps its place.
 */
function repaintDots(): void {
  for (const tone of ["running", "failed"]) {
    if (document.querySelector(`.thread-run.${tone}`)) continue;
    for (const dot of document.querySelectorAll<HTMLElement>(`.thread-dot[aria-label="Agent Session ${tone}"]`)) dot.remove();
  }
}

/** The question the ✕ puts before it deletes: both things it takes are the owner's to lose. */
const DISMISS = "Dismiss this run? Its record and resume command will be deleted.";

/**
 * ✕: a finished run's turn goes, and so does its record — once the owner has said so. A run still
 * going stays where it is.
 */
async function drop(button: HTMLButtonElement): Promise<void> {
  const turn = button.closest<HTMLElement>("[data-agent-session]");
  const path = turn ? pathOf(turn) : null;
  if (!turn || !path) return;
  if (!confirm(DISMISS)) return;
  const response = await fetch(path, { method: "DELETE" }).catch(() => null);
  if (!response?.ok) return;
  turn.remove();
  repaintDots();
}

/**
 * Follows the runs the page was rendered in the middle of: a page opened or read again while a
 * session runs shows its turn running, and nothing else would start the poll.
 */
export function resumeAgentSessions(): void {
  for (const turn of document.querySelectorAll<HTMLElement>(".thread-run.running[data-agent-session]")) {
    const path = pathOf(turn);
    if (path) void follow(path);
  }
}

export function installAgentSessions(): void {
  document.addEventListener("click", (event) => {
    const dismiss = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-agent-dismiss]");
    if (dismiss) void drop(dismiss);
  });
  // The script runs before the page body is parsed: the rendered state is read once it is.
  document.addEventListener("DOMContentLoaded", resumeAgentSessions);
}
