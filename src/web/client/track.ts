// The Track button: one POST, then the page the repository now lives on. Search's empty state
// and both untracked stubs carry it, and the handler is delegated, so it covers a button that
// arrives with either.

import { itemHref, repoHref } from "../hrefs.ts";

/** What the route answers: GitHub's spelling of the name, or why it would not track it. */
interface Answer {
  repo?: unknown;
  error?: unknown;
}

const PENDING_LABEL = "Tracking…";
const FAILED_NOTE = "Couldn't reach GitHub, try again";

/** The button, and the note beside it that says why GitHub would not track the repository. */
export const trackButton = (repo: string, number: number | null): HTMLButtonElement => {
  const button = document.createElement("button");
  button.className = "branch-update";
  button.type = "button";
  button.textContent = "Track";
  button.dataset["track"] = repo;
  if (number !== null) button.dataset["trackNumber"] = String(number);
  return button;
};

export const trackNote = (): HTMLElement => {
  const note = document.createElement("span");
  note.className = "track-error";
  note.setAttribute("role", "status");
  note.dataset["trackError"] = "";
  return note;
};

/** One POST, and the two things the page does about it: open the page, or say why it cannot. */
async function track(button: HTMLButtonElement): Promise<void> {
  const repo = button.dataset["track"];
  if (!repo) return;
  const raw = button.dataset["trackNumber"];
  const number = raw === undefined ? null : Number(raw);
  const note = button.parentElement?.querySelector<HTMLElement>("[data-track-error]") ?? null;
  const label = button.textContent ?? "Track";
  button.disabled = true;
  button.textContent = PENDING_LABEL;
  if (note) note.textContent = "";

  let status = 0;
  let answer: Answer = {};
  try {
    const response = await fetch(`/api/track/${repo}`, { method: "POST" });
    status = response.status;
    // A 403 or a 405 answers words, not JSON: that throw is the same failure as no answer at all.
    answer = (await response.json()) as Answer;
  } catch {
    status = 0;
  }

  // The name GitHub answered with, not the one typed: a repository's own spelling is the page's.
  if (status === 200 && typeof answer.repo === "string") {
    window.location.href = number === null ? repoHref(answer.repo) : itemHref(answer.repo, number);
    return;
  }
  button.disabled = false;
  button.textContent = label;
  if (!note) return;
  note.textContent =
    (status === 404 || status === 502) && typeof answer.error === "string" ? answer.error : FAILED_NOTE;
}

export function installTrack(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-track]");
    if (!button || button.disabled) return;
    void track(button);
  });
}
