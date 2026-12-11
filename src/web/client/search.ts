// The Search picker: ⌘K from any page opens a modal that asks the server what the cache holds.
// Rows are built with textContent, so a title can never inject markup; a stale answer is
// dropped by sequence number.

import { itemIcon, itemStateClass } from "../badge.ts";
import type { ItemKind, ItemState } from "../../github/types.ts";
import { trackButton, trackNote } from "./track.ts";

interface Hit {
  kind: ItemKind | "repo" | "open";
  repo: string;
  number: number | null;
  title: string;
  state: ItemState | null;
  isDraft: boolean;
  href: string;
}

/** An Item row: the only rows that carry a mark, a number and a repository column. */
const isItemHit = (hit: Hit): hit is Hit & { kind: ItemKind; state: ItemState } =>
  hit.kind === "pr" || hit.kind === "issue";

interface Groups {
  /** The Item a pasted reference names but Forge View does not hold: shown above the groups. */
  open: Hit | null;
  /** The repository a reference names that is not tracked, for the empty state. */
  untracked: { repo: string; number: number | null } | null;
  pullRequests: Hit[];
  issues: Hit[];
  repositories: Hit[];
}

const GROUPS: { key: "pullRequests" | "issues" | "repositories"; label: string }[] = [
  { key: "pullRequests", label: "Pull requests" },
  { key: "issues", label: "Issues" },
  { key: "repositories", label: "Repositories" },
];

/**
 * ⌘K and Ctrl+K open the picker. ⇧ is part of the Agent Panel's chord (⌘⇧K), and Alt is nobody's,
 * so both are excluded here rather than left to whichever listener ran first.
 */
export const isSearchKey = (
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
): boolean =>
  !event.altKey && !event.shiftKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";

export function installSearch(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;
  const input = document.getElementById("search-input") as HTMLInputElement | null;
  const hint = document.getElementById("search-hint");
  const list = document.getElementById("search-results");
  const trigger = document.getElementById("search-open");
  if (!modal || !input || !hint || !list || !trigger) return;
  /** The hint line as the page shipped it, restored whenever the query goes empty. */
  const hintContent = [...hint.childNodes];

  /** The flattened hits, in the order the rows appear: `rows()[i]` shows `hits[i]`. */
  let hits: Hit[] = [];
  let selected = -1;
  /** The sequence number of the newest query; an older answer is ignored. */
  let asked = 0;
  let pending: AbortController | null = null;
  /** The empty state's Track button, while it is on screen: Enter presses it like a row. */
  let offered: HTMLButtonElement | null = null;

  const rows = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[role="option"]')];

  const select = (index: number): void => {
    const options = rows();
    const at = options.length ? (index + options.length) % options.length : -1;
    selected = at;
    options.forEach((option, i) => option.setAttribute("aria-selected", String(i === at)));
    if (at < 0) input.removeAttribute("aria-activedescendant");
    else {
      input.setAttribute("aria-activedescendant", options[at]!.id);
      options[at]!.scrollIntoView({ block: "nearest" });
    }
  };

  const go = (hit: Hit, newTab: boolean): void => {
    modal.close();
    if (newTab) window.open(hit.href, "_blank", "noopener");
    else window.location.href = hit.href;
  };

  const row = (hit: Hit, index: number): HTMLElement => {
    const element = document.createElement("div");
    element.className = "search-row";
    element.id = `search-hit-${index}`;
    element.setAttribute("role", "option");
    element.setAttribute("aria-selected", "false");
    // A Repository row's title is already its name, and an open row's already names its Item:
    // neither carries an icon, a state badge or a repository column.
    const item = isItemHit(hit);
    if (item) {
      // The hit's own state, not its kind's: a merged or closed PR is not the open glyph.
      const icon = document.createElement("span");
      icon.className = `pr-icon ${itemStateClass(hit)}`;
      icon.innerHTML = String(itemIcon(hit)); // a constant, never data
      const number = document.createElement("span");
      number.className = "num";
      number.textContent = `#${hit.number}`;
      element.append(icon, number);
    }
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = hit.title;
    element.append(title);
    if (item) {
      const repo = document.createElement("span");
      repo.className = "repo";
      repo.textContent = hit.repo;
      element.append(repo);
    }
    element.addEventListener("click", (event) => go(hit, event.metaKey || event.ctrlKey));
    return element;
  };

  const clear = (): void => {
    hits = [];
    offered = null;
    list.replaceChildren();
    select(-1);
    hint.replaceChildren(...hintContent);
    hint.hidden = false;
    input.setAttribute("aria-expanded", "false");
  };

  const show = (groups: Groups): void => {
    hits = [];
    const contents = document.createDocumentFragment();
    // The Item the reference names comes first, so Enter opens it: selected below like any row.
    if (groups.open) {
      contents.append(row(groups.open, hits.length));
      hits.push(groups.open);
    }
    for (const { key, label } of GROUPS) {
      const found = groups[key];
      if (!found.length) continue;
      const group = document.createElement("div");
      group.className = "search-group-wrap";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      const heading = document.createElement("div");
      heading.className = "search-group";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = label;
      group.append(heading);
      for (const hit of found) {
        group.append(row(hit, hits.length));
        hits.push(hit);
      }
      contents.append(group);
    }
    if (hits.length) {
      hint.hidden = true;
      offered = null;
    } else if (groups.untracked === null) {
      hint.hidden = false;
      offered = null;
      hint.textContent = "No matches.";
    } else {
      const { repo, number } = groups.untracked;
      offered = trackButton(repo, number);
      hint.hidden = false;
      // The empty state's one row: what the name is, then the button that tracks it.
      hint.replaceChildren(`${repo} is not a Tracked Repository `, offered, trackNote());
    }
    list.replaceChildren(contents);
    input.setAttribute("aria-expanded", String(hits.length > 0));
    select(hits.length ? 0 : -1);
  };

  async function ask(query: string): Promise<void> {
    const mine = ++asked;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
      const groups = (await response.json()) as Groups;
      if (mine === asked) show(groups);
    } catch {
      // Aborted by a newer keystroke, or the server is gone: keep what is already on screen.
    }
  }

  const openPicker = (): void => {
    input.value = "";
    clear();
    modal.showModal();
    input.focus();
  };

  trigger.addEventListener("click", openPicker);
  // Home's empty state offers the same door, and it is parsed after this script: a click on any
  // control that names the picker opens it, empty, exactly as the sidebar's Search entry does.
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest("[data-search-open]")) openPicker();
  });

  // ⌘K toggles from anywhere, including while another field has focus. A modal dialog gives
  // the dimmed backdrop, Esc to close, and focus back to the previous element on close.
  document.addEventListener("keydown", (event) => {
    if (!isSearchKey(event)) return;
    event.preventDefault();
    if (modal.open) modal.close();
    else openPicker();
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal) modal.close(); // the backdrop: clicks inside land on a child
  });

  input.addEventListener("input", () => {
    if (!input.value.trim()) {
      asked++;
      pending?.abort();
      clear();
      return;
    }
    void ask(input.value);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(selected + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      const hit = hits[selected];
      if (!hit) {
        // An empty answer offers the one thing it can: guess no further, press what is there.
        if (!offered) return;
        event.preventDefault();
        offered.click();
        return;
      }
      event.preventDefault();
      go(hit, event.metaKey || event.ctrlKey);
    }
  });
}
