// Diff view switch: Stacked or Split. The server sends only the stacked rendering; a file's split
// table is built here from its stacked lines the first time the split view shows that file, so a
// PR read stacked never pays for it. `data-diff-view` on <html> picks the rendering (CSS) and is
// set before first paint by the inline script in <head>. Handlers are delegated: the Diff pane can
// arrive in a streamed section after this script ran.

import { MARK, pairRows, type Row } from "../../diff.ts";
import { splitHtml } from "../diff.ts";

const KEY = "forge-diff-view";

/** Every kind a stacked line's class can name, one per `Row["kind"]`. */
const KINDS = ["hunk", "add", "del", "ctx", "note"] as const;

const lineNumber = (cell: Element): number | null => (cell.textContent ? Number(cell.textContent) : null);

/** The rows behind one file's stacked lines: the kind is the class, the numbers the two `.ln` cells. */
export function rowsFrom(stacked: Element): Row[] {
  return [...stacked.querySelectorAll(".dl")].flatMap((line) => {
    const kind = KINDS.find((known) => line.classList.contains(known));
    if (!kind) return [];
    const [old, next] = [...line.querySelectorAll(".ln")].map(lineNumber);
    // The stacked text starts with the row's marker, which the split cells leave out.
    const text = line.querySelector(".tx")?.textContent ?? "";
    return [{ kind, old: old ?? null, new: next ?? null, text: text.slice(MARK[kind].length) }];
  });
}

/** Builds one file's split table from its stacked lines, once: a built file already has it next. */
function buildSplit(file: Element): void {
  const stacked = file.querySelector<HTMLElement>(".diff-stacked");
  if (!stacked || stacked.nextElementSibling?.classList.contains("diff-split")) return;
  stacked.insertAdjacentHTML("afterend", String(splitHtml(pairRows(rowsFrom(stacked)))));
}

/** Says which view is on: both buttons carry `aria-pressed` from the same dataset the CSS reads.
 * `<html>` carries the dataset too, so the selector names the buttons and not the attribute. */
function syncViewButtons(): void {
  const split = document.documentElement.dataset["diffView"] === "split";
  for (const button of document.querySelectorAll<Element>("button[data-diff-view]")) {
    button.setAttribute("aria-pressed", String(split === (button.getAttribute("data-diff-view") === "split")));
  }
}

/** Builds the split table of every file split shows now, which is the expanded ones. */
export function syncSplitViews(): void {
  // A streamed Diff pane brings its own switch: the pressed button follows every place the view is
  // named, so this is here and not only where the dataset is written.
  syncViewButtons();
  if (document.documentElement.dataset["diffView"] !== "split") return;
  for (const file of document.querySelectorAll<Element>("details.file[open]")) buildSplit(file);
}

export function installDiffView(): void {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("button[data-diff-view]");
    if (!button) return;
    const split = button.dataset["diffView"] === "split";
    if (split) document.documentElement.dataset["diffView"] = "split";
    else delete document.documentElement.dataset["diffView"];
    try {
      localStorage.setItem(KEY, split ? "split" : "stacked");
    } catch {
      // private mode: the switch still works for this page load
    }
    syncSplitViews();
  });
  // `toggle` does not bubble: the capture phase is how an expanded file is heard. A file over
  // 400 changed lines starts collapsed and builds its table only when opened.
  document.addEventListener("toggle", () => syncSplitViews(), true);
  // This script runs before the page body, so the files a page renders are here only once parsed.
  // A Diff pane in a streamed section arrives later and syncs itself (client/sections.ts).
  document.addEventListener("DOMContentLoaded", () => syncSplitViews());
}
