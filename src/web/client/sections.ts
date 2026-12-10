// Sections: the shell ships skeletons, the server streams one chunk per section, and this
// is the one place that puts a section on screen.

import { syncCompactBar } from "./compact.ts";
import { mountPageGraph } from "./graph.ts";
import { mountAgentPanel } from "./agent-panel.ts";
import { syncSplitViews } from "./diff.ts";
import { syncTab } from "./tabs.ts";

export interface SectionPayload {
  repo?: string;
  html?: string;
  message?: string;
  /** A Repo page's list: the pane it belongs to, and which of its two sides. */
  tab?: string;
  list?: string;
}

/** The page's element for a repository: Home's section waiting to become it, or the Repo page itself. */
const pageOf = (repo: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-repo]")].find((node) => node.dataset["repo"] === repo);

/** The descendants of `from` that `selector` matches and whose `dataset[key]` is `value`: compared, never put in a selector. */
const withData = (from: Element, selector: string, key: string, value: string): HTMLElement | undefined =>
  [...from.querySelectorAll<HTMLElement>(selector)].find((node) => node.dataset[key] === value);

/** Replaces a repository's skeleton with its rendered section, or drops it when it has nothing to show. */
function replaceRepo(repo: string, html: string): void {
  const skeleton = pageOf(repo);
  if (!skeleton) return;
  if (html) skeleton.outerHTML = html;
  else skeleton.remove();
  syncTab(); // a Repo page's tabs can arrive with its lists
}

/** Fills the list the page drew a skeleton for: the pane and side its section names. */
function fillList(repo: string, tab: string, list: string, html: string): void {
  const pane = pageOf(repo);
  const slot = pane && withData(pane, "[data-pane]", "pane", tab);
  // The rows container, never the Open / Closed switch the pane draws above it with the same side.
  const target = slot && withData(slot, ".repo-list[data-list]", "list", list);
  if (target) target.innerHTML = html;
}

function handle(section: string, payload: SectionPayload): void {
  switch (section) {
    case "repo":
      if (payload.repo) replaceRepo(payload.repo, payload.html ?? "");
      return;
    case "list":
      if (payload.repo && payload.tab && payload.list) fillList(payload.repo, payload.tab, payload.list, payload.html ?? "");
      return;
    case "item": {
      const page = document.getElementById("item-page");
      if (page && payload.html) page.outerHTML = payload.html;
      syncTab();
      mountPageGraph();
      syncCompactBar(); // the head the header's pinned line follows has just been replaced
      mountAgentPanel(); // the Agent Panel that arrived with it, and a run it arrived in the middle of
      syncSplitViews(); // a Diff pane that arrives after split was picked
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
      line.setAttribute("role", "status"); // the failure lands without focus: it is announced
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
