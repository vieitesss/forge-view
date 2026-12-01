// Changed files, with a stacked (unified) and a split (side-by-side) view. The view is a
// switch remembered in localStorage; files over ~300 changed lines start collapsed.

import type { ChangedFile } from "../src/domain.ts";
import { esc } from "./sections.ts";

const COLLAPSE_OVER = 300;
const VIEW_KEY = "forge-diff-view";

type View = "stacked" | "split";

let view: View = "stacked";
let files: ChangedFile[] = [];
const open = new Map<number, boolean>();

/** The line's kind and its text without the +/- marker: the background says add or remove. */
function classify(line: string): { cls: "add" | "del" | "hunk" | ""; text: string } {
  if (line.startsWith("@@") || line.startsWith("\\")) return { cls: "hunk", text: line };
  if (line.startsWith("+")) return { cls: "add", text: line.slice(1) };
  if (line.startsWith("-")) return { cls: "del", text: line.slice(1) };
  return { cls: "", text: line.startsWith(" ") ? line.slice(1) : line };
}

function stackedHtml(patch: string): string {
  const lines = patch.split("\n").map((line) => {
    const { cls, text } = classify(line);
    return `<div class="dl ${cls}">${esc(text)}</div>`;
  });
  return `<div class="diff">${lines.join("")}</div>`;
}

/**
 * Side by side like GitHub: left is the old file (context and removals), right the new
 * file (context and additions). A run of removals pairs row by row with the run of
 * additions that follows it; whatever has no partner faces an empty cell.
 */
function splitHtml(patch: string): string {
  const lines = patch.split("\n");
  const rows: string[] = [];
  const cell = (cls: string, text: string | undefined): string =>
    text === undefined ? `<td class="${cls.replace(/add|del/, "gap")}"></td>` : `<td class="${cls}">${esc(text)}</td>`;
  let index = 0;
  while (index < lines.length) {
    const { cls, text } = classify(lines[index] ?? "");
    if (cls === "hunk") {
      rows.push(`<tr class="hunk"><td colspan="2">${esc(text)}</td></tr>`);
      index++;
    } else if (cls === "") {
      rows.push(`<tr><td class="left">${esc(text)}</td><td>${esc(text)}</td></tr>`);
      index++;
    } else {
      const removed: string[] = [];
      const added: string[] = [];
      while (index < lines.length && classify(lines[index] ?? "").cls === "del") removed.push(classify(lines[index++] ?? "").text);
      while (index < lines.length && classify(lines[index] ?? "").cls === "add") added.push(classify(lines[index++] ?? "").text);
      for (let row = 0; row < Math.max(removed.length, added.length); row++) {
        rows.push(`<tr>${cell("left del", removed[row])}${cell("add", added[row])}</tr>`);
      }
    }
  }
  return `<table class="diff-split">${rows.join("")}</table>`;
}

function fileHtml(file: ChangedFile, index: number): string {
  const changed = file.additions + file.deletions;
  const expanded = open.get(index) ?? changed <= COLLAPSE_OVER;
  const body = expanded ? (view === "split" ? splitHtml(file.patch) : stackedHtml(file.patch)) : "";
  return `<div class="file">
  <div class="file-head">
    <button class="file-toggle" data-file-toggle="${index}" aria-expanded="${expanded}">${expanded ? "▾" : "▸"}</button>
    <span class="name">${esc(file.filename)}</span>
    <span class="muted">${esc(file.status)} +${file.additions} −${file.deletions}${changed > COLLAPSE_OVER ? " · large, collapsed" : ""}</span>
  </div>${body}</div>`;
}

function paint(): void {
  const target = document.getElementById("s-diff");
  if (!target) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#diff-view-switch [data-view]")) {
    button.classList.toggle("active", button.dataset["view"] === view);
  }
  target.innerHTML = files.map(fileHtml).join("") || '<p class="muted">no changed files</p>';
  for (const button of target.querySelectorAll<HTMLButtonElement>("[data-file-toggle]")) {
    button.addEventListener("click", () => {
      const index = Number(button.dataset["fileToggle"]);
      const file = files[index];
      if (!file) return;
      open.set(index, !(open.get(index) ?? file.additions + file.deletions <= COLLAPSE_OVER));
      paint();
    });
  }
}

/** Render the changed files section; called once, when its stream event arrives. */
export function renderDiff(next: ChangedFile[], heading?: string): void {
  files = next;
  const stored = localStorage.getItem(VIEW_KEY);
  view = stored === "split" ? "split" : "stacked";
  if (heading) {
    const headingElement = document.getElementById("h-diff");
    if (headingElement) headingElement.textContent = heading;
  }
  document.querySelector('[data-section="diff"]')?.removeAttribute("hidden");
  for (const button of document.querySelectorAll<HTMLButtonElement>("#diff-view-switch [data-view]")) {
    button.addEventListener("click", () => {
      view = button.dataset["view"] === "split" ? "split" : "stacked";
      localStorage.setItem(VIEW_KEY, view);
      paint();
    });
  }
  paint();
}
