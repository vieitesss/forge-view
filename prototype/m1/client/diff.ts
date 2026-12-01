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

function stackedHtml(patch: string): string {
  const lines = patch.split("\n").map((line) => {
    const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
    return cls ? `<span class="${cls}">${esc(line)}</span>` : esc(line);
  });
  return `<div class="diff">${lines.join("\n")}</div>`;
}

/** Pair deletions with additions per hunk: the usual side-by-side reading of a patch. */
function splitHtml(patch: string): string {
  const lines = patch.split("\n");
  const rows: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.startsWith("@@") || line.startsWith("\\")) {
      rows.push(`<tr class="hunk"><td colspan="2">${esc(line)}</td></tr>`);
      index++;
      continue;
    }
    if (line.startsWith("-")) {
      const removed: string[] = [];
      while (index < lines.length && (lines[index] ?? "").startsWith("-")) removed.push((lines[index++] as string).slice(1));
      const added: string[] = [];
      while (index < lines.length && (lines[index] ?? "").startsWith("+")) added.push((lines[index++] as string).slice(1));
      for (let row = 0; row < Math.max(removed.length, added.length); row++) {
        const left = removed[row];
        const right = added[row];
        rows.push(
          `<tr><td class="left ${left === undefined ? "gap" : "del"}">${left === undefined ? "" : esc(left)}</td>` +
            `<td class="${right === undefined ? "gap" : "add"}">${right === undefined ? "" : esc(right)}</td></tr>`,
        );
      }
      continue;
    }
    const text = esc(line.startsWith(" ") ? line.slice(1) : line);
    rows.push(`<tr><td class="left">${text}</td><td>${text}</td></tr>`);
    index++;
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
