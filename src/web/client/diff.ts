// Diff view switch: Stacked or Split. The server sends only the stacked rendering; a file's split
// table is built here from its stacked lines, the first time split shows that file, so a PR read
// stacked never pays for it. `data-diff-view` on <html> picks the rendering (CSS) and is set
// before first paint by the inline script in <head>. Handlers are delegated: the Diff pane can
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

/** Whether the split rendering is the one on screen. */
const splitting = (): boolean => document.documentElement.dataset["diffView"] === "split";

/** The page's changed files: a streamed Diff pane brings its own. */
const files = (): Element[] => [...document.querySelectorAll<Element>("details.file")];

/** The files that have been on screen at least once: Split builds theirs the moment it is picked. */
let shown = new WeakSet<Element>();

/** The one observer the client keeps; it builds a file's table the first time that file shows. */
let observer: IntersectionObserver | null = null;

/** Builds one file's split table from its stacked lines, once: a built file already has it next. */
function buildSplit(file: Element): void {
  const stacked = file.querySelector<HTMLElement>(".diff-stacked");
  if (!stacked || stacked.nextElementSibling?.classList.contains("diff-split")) return;
  stacked.insertAdjacentHTML("afterend", String(splitHtml(pairRows(rowsFrom(stacked)))));
}

/** Builds the tables split can show now, which are the files the owner has already had on screen. */
function buildShown(): void {
  // With no observer there is no "on screen": the expanded files are what split can show.
  if (observer === null) {
    for (const file of files()) if (file.hasAttribute("open")) buildSplit(file);
    return;
  }
  for (const file of files()) if (shown.has(file)) buildSplit(file);
}

/** Says which view is on: both buttons carry `aria-pressed` from the same dataset the CSS reads.
 * `<html>` carries the dataset too, so the selector names the buttons and not the attribute. */
function syncViewButtons(): void {
  const split = splitting();
  for (const button of document.querySelectorAll<Element>("button[data-diff-view]")) {
    button.setAttribute("aria-pressed", String(split === (button.getAttribute("data-diff-view") === "split")));
  }
}

/** Points the observer at the files that have not been on screen yet, and drops the ones a
 * streamed section replaced. */
function watch(): void {
  if (observer === null) return;
  observer.disconnect();
  for (const file of files()) if (!shown.has(file)) observer.observe(file);
}

/** Builds the split table of every file split can show now, which is the ones on screen. */
export function syncSplitViews(): void {
  // A streamed Diff pane brings its own switch: the pressed button follows every place the view is
  // named, so this is here and not only where the dataset is written.
  syncViewButtons();
  if (splitting()) buildShown();
  watch();
}

export function installDiffView(): void {
  shown = new WeakSet();
  observer = null;
  // Without an observer nothing can come on screen unseen: `buildShown` falls back to the open files.
  if (typeof IntersectionObserver !== "undefined") {
    const watching = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        shown.add(entry.target);
        watching.unobserve(entry.target); // the first show is the only one that builds
        if (splitting()) buildSplit(entry.target);
      }
    });
    observer = watching;
  }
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
  // 400 changed lines starts collapsed, and builds its table only when opened or scrolled to.
  document.addEventListener(
    "toggle",
    (event) => {
      const file = (event.target as Element | null)?.closest<Element>("details.file");
      if (!file || !(file as HTMLDetailsElement).open || !splitting()) return;
      shown.add(file);
      buildSplit(file);
    },
    true,
  );
  // This script runs before the page body, so the files a page renders are here only once parsed.
  // A Diff pane in a streamed section arrives later and syncs itself (client/sections.ts).
  document.addEventListener("DOMContentLoaded", () => syncSplitViews());
}
