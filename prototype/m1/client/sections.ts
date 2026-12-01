// Sections: the shell ships skeletons, the server streams one chunk per section, and this
// is the one place that puts a section on screen.

import type { ChangedFile, GraphData, ItemRef } from "../src/domain.ts";
import { renderDiff } from "./diff.ts";
import { mountGraph } from "./graph.ts";
import { showTab } from "./tabs.ts";

export interface SectionPayload {
  html?: string;
  heading?: string;
  title?: string;
  kind?: ItemRef["kind"];
  graph?: GraphData;
  files?: ChangedFile[];
  message?: string;
  remove?: boolean;
}

export const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

function fill(section: string, html: string, heading?: string): void {
  if (heading) {
    const headingElement = document.getElementById(`h-${section}`);
    if (headingElement) headingElement.textContent = heading;
  }
  const body = document.getElementById(`s-${section}`);
  if (body) body.innerHTML = html;
  document.querySelector(`[data-section="${section}"]`)?.removeAttribute("hidden");
}

function remove(section: string): void {
  document.querySelector(`[data-section="${section}"]`)?.remove();
}

function showError(message: string): void {
  const box = document.getElementById("page-errors");
  if (!box) return;
  const line = document.createElement("p");
  line.className = "muted";
  line.textContent = `could not load: ${message}`;
  box.append(line);
}

function handle(section: string, payload: SectionPayload): void {
  switch (section) {
    case "head": {
      const title = document.getElementById("item-title");
      if (title && payload.title) title.textContent = payload.title;
      const meta = document.getElementById("item-meta");
      if (meta && payload.html) meta.innerHTML = payload.html;
      if (payload.kind === "issue") {
        for (const panel of document.querySelectorAll("[data-pr-only]")) panel.remove();
        showTab();
      }
      return;
    }
    case "graph": {
      const container = document.getElementById("graph");
      if (!container || !payload.graph) {
        remove("graph");
        return;
      }
      mountGraph(container, payload.graph);
      return;
    }
    case "diff":
      if (payload.files) renderDiff(payload.files, payload.heading);
      else remove("diff");
      return;
    case "error":
      showError(payload.message ?? "unknown error");
      return;
    default:
      if (payload.remove) remove(section);
      else fill(section, payload.html ?? "", payload.heading);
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
