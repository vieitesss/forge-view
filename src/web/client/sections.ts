// Sections: the shell ships skeletons, the server streams one chunk per section, and this
// is the one place that puts a section on screen.

import { html, type SafeHtml } from "../html.ts";
import { syncCompactBar } from "./compact.ts";
import { mountPageGraph } from "./graph.ts";
import { mountAgentPanel } from "./agent-panel.ts";
import { syncSplitViews } from "./diff.ts";
import { syncTab } from "./tabs.ts";
import { paintTokens } from "./tokens.ts";

export interface SectionPayload {
  repo?: string;
  html?: string;
  message?: string;
  /** A Repo page's list: the pane it belongs to, and which of its two sides. */
  tab?: string;
  list?: string;
  /** An Item page's part: the one slot of the page this section's markup belongs in. */
  part?: string;
  /** The token palette the markup names its code colours in: a part can draw a colour pair the page
   * was not drawn with, and its class is only a colour once this is the page's stylesheet. */
  tokens?: string;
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
  if (!target) return;
  target.innerHTML = html;
  target.removeAttribute("data-waiting"); // its own section landed: the ended-document check leaves it alone
}

function handle(section: string, payload: SectionPayload): void {
  paintTokens(payload.tokens);
  switch (section) {
    case "repo":
      if (payload.repo) replaceRepo(payload.repo, payload.html ?? "");
      return;
    case "list":
      if (payload.repo && payload.tab && payload.list) fillList(payload.repo, payload.tab, payload.list, payload.html ?? "");
      return;
    case "item":
      if (payload.part && fillItemPart(payload.part, payload.html ?? "")) mountItemPart(payload.part);
      return;
    case "notfound": {
      // gh does not have the Item: the whole skeleton the page started with gives way to the words
      // the 404 page draws, in the tab that is already open.
      const page = document.getElementById("item-page");
      if (page) page.outerHTML = payload.html ?? "";
      return;
    }
    case "empty": {
      // Home drew nothing once every repository had answered: the block the page kept hidden is
      // what it says, in the words the server wrote there.
      document.getElementById("home-empty")?.removeAttribute("hidden");
      return;
    }
    case "error": {
      // A failure says itself once: the reason and the way back, in the slots the stream leaves
      // waiting — instead of those slots' own "did not load" line repeating it under the reason.
      const line = failedLine(payload.message ?? "unknown error");
      const waiting = [...document.querySelectorAll("[data-waiting]")];
      if (waiting.length === 0) {
        // Nothing was waiting for this section: the page holds what it drew, and the line lands under it.
        document.querySelector("main")?.insertAdjacentHTML("beforeend", String(line));
        return;
      }
      for (const node of waiting) {
        node.innerHTML = String(line);
        node.removeAttribute("data-waiting"); // its line is not the skeleton's: the ended-document check leaves it alone
      }
      return;
    }
  }
}

/**
 * Puts one part of an Item page on screen: its markup replaces the slot that names it, or, when
 * the Item has no such part, takes the slot away. Returns whether anything changed.
 */
function fillItemPart(part: string, html: string): boolean {
  const page = document.getElementById("item-page");
  const slot = page && withData(page, "[data-part]", "part", part);
  if (!slot) return false;
  if (html === "") slot.remove();
  else slot.outerHTML = html;
  return true;
}

/**
 * What a part needs once its markup is on the page: the same mounts a load runs for it, and none
 * for the parts that did not change — a Diff keeps its open files, a graph its placed nodes.
 */
function mountItemPart(part: string): void {
  switch (part) {
    case "head":
      syncCompactBar(); // the head the bar's pinned line follows has just been replaced
      return;
    case "bar":
      syncTab(); // the tabs arrive with it
      return;
    case "overview":
      mountPageGraph();
      return;
    case "diff":
      syncSplitViews(); // a Diff pane that arrives after split was picked
      return;
    case "panel":
      mountAgentPanel(); // the Agent Panel, and a run it arrived in the middle of
      return;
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

/** What a skeleton leaves behind when the stream ended before its section did: the line, and the way back. */
const ABANDONED = `<p class="muted" role="status">This part did not load. <a href="">Reload</a></p>`;

/**
 * What the stream says when a section failed instead: the reason, and the same way back. It goes
 * where the page was waiting, so a failure reads as one message rather than two.
 */
const failedLine = (reason: string): SafeHtml =>
  html`<p class="muted" role="status">could not load: ${reason} <a href="">Reload</a></p>`;

/**
 * Gives every skeleton the document ended without filling a line in its place: a stream that broke
 * mid-page (a restart, a dropped connection, a throw) would otherwise leave it animating forever.
 * Only a finished document counts — one still streaming has not failed to send anything yet.
 */
export function fillAbandonedSections(): void {
  for (const node of document.querySelectorAll("[data-waiting]")) {
    // The waiting node is the slot itself (a tab's pane, a list, a page), which the page's own rules
    // find by the attributes it carries: the line goes inside the slot, and only the hook goes.
    node.innerHTML = ABANDONED;
    node.removeAttribute("data-waiting");
  }
}

declare global {
  interface Window {
    __pending?: Array<[string, unknown]>;
    __section?: (section: string, payload: unknown) => void;
  }
}
