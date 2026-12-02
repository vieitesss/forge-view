// Sections: the shell ships skeletons, the server streams one chunk per section, and this
// is the one place that puts a section on screen.

import { mountPageGraph } from "./graph.ts";
import { resumeAgentSessions } from "./agent-session.ts";
import { syncSplitViews } from "./diff.ts";
import { syncTab } from "./tabs.ts";

export interface SectionPayload {
  repo?: string;
  /** The Markdown box this section fills; the box carries the same id. */
  id?: string;
  html?: string;
  message?: string;
}

/** Replaces a repository's skeleton with its rendered section, or drops it when it has nothing to show. */
function replaceRepo(repo: string, html: string): void {
  const skeleton = [...document.querySelectorAll<HTMLElement>("[data-repo]")].find((node) => node.dataset["repo"] === repo);
  if (!skeleton) return;
  if (html) skeleton.outerHTML = html;
  else skeleton.remove();
  syncTab(); // a Repo page's tabs can arrive with its lists
}

function handle(section: string, payload: SectionPayload): void {
  switch (section) {
    case "repo":
      if (payload.repo) replaceRepo(payload.repo, payload.html ?? "");
      return;
    case "item": {
      const page = document.getElementById("item-page");
      if (page && payload.html) page.outerHTML = payload.html;
      syncTab();
      mountPageGraph();
      resumeAgentSessions(); // a run the streamed Item arrived in the middle of
      syncSplitViews(); // a Diff pane that arrives after split was picked
      return;
    }
    case "markdown": {
      // A body GitHub rendered after the page went out: its box waits in place under this id.
      const box = payload.id ? document.getElementById(payload.id) : null;
      if (box && payload.html) box.outerHTML = payload.html;
      return;
    }
    case "empty": {
      const empty = document.getElementById("home-empty");
      if (empty) empty.innerHTML = payload.html ?? "";
      return;
    }
    case "error": {
      const line = document.createElement("p");
      line.className = "muted";
      line.textContent = `could not load: ${payload.message ?? "unknown error"}`;
      document.querySelector("main")?.append(line);
      return;
    }
  }
}

/**
 * Take over `window.__section` (the shell's queue) and drain whatever arrived before this
 * script ran.
 */
export function installSections(): void {
  const pending = window.__pending ?? [];
  window.__pending = [];
  window.__section = handle as (section: string, payload: unknown) => void;
  for (const [section, payload] of pending) handle(section, payload as SectionPayload);
}

declare global {
  interface Window {
    __pending?: Array<[string, unknown]>;
    __section?: (section: string, payload: unknown) => void;
  }
}
