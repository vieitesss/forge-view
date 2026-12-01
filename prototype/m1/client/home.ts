// Home: render at once, then append one section per Tracked Repository as its snapshot
// arrives. A repository gets a section only when it has at least one In-flight PR.

import type { InFlightPR, RepoSnapshot } from "../src/domain.ts";
import { esc } from "./sections.ts";
import { PR_ICON } from "../src/icons.ts";

/** "3d ago" style age; the full timestamp stays in the title attribute. */
function ago(iso: string | null): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  const days = Math.round(minutes / (60 * 24));
  return days < 60 ? `${days}d ago` : `${Math.round(days / 30)}mo ago`;
}

/**
 * One In-flight PR as one row. The markup is the same for all three variants (CSS lays it
 * out); the title is the only link, so it takes focus first and carries the hover card.
 */
function prRow(entry: InFlightPR): string {
  const ref = entry.item;
  return `<div class="pr-row"><span class="pr-icon state-${esc(ref.state.toLowerCase())}">${PR_ICON}</span>
    <a class="pr-title item-ref" href="/item/${esc(ref.repo)}/${ref.number}" data-gh-item="${esc(ref.id)}">${esc(ref.title)}</a>
    <span class="pr-meta"><span class="pr-num">#${ref.number}</span><span class="pr-author">${esc(ref.author ?? "ghost")}</span><time class="pr-updated" datetime="${esc(ref.updatedAt ?? "")}" title="${esc(ref.updatedAt ?? "")}">${esc(ago(ref.updatedAt))}</time></span></div>`;
}

/** Column labels, shown by variant C only. */
const PR_HEAD = '<div class="pr-head"><span></span><span>#</span><span>Title</span><span>Author</span><span>Updated</span></div>';

/** One Tracked Repository with In-flight PRs: its name, its way out, its rows. */
function repoSection(snapshot: RepoSnapshot): HTMLElement {
  const wrapper = document.createElement("section");
  wrapper.className = "repo-group";
  wrapper.innerHTML = `<h2><a href="/repo/${esc(snapshot.repo)}">${esc(snapshot.repo)}</a>
    <a class="gh" href="${esc(snapshot.url)}" target="_blank" rel="noreferrer">↗ GitHub</a></h2>
    ${PR_HEAD}${snapshot.inFlight.map(prRow).join("")}`;
  return wrapper;
}

const VARIANTS = ["a", "b", "c"] as const;
const VARIANT_KEY = "forge-home-variant";

/** The Variant A / B / C control: sets `data-variant` on the list and remembers the choice. */
function installVariantSwitch(list: HTMLElement): void {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(VARIANT_KEY);
  } catch {
    // private mode: keep the default for this page load
  }
  const apply = (choice: string): void => {
    list.dataset["variant"] = choice;
    for (const button of document.querySelectorAll<HTMLButtonElement>("#home-variant [data-variant]")) {
      button.classList.toggle("active", button.dataset["variant"] === choice);
    }
  };
  apply(VARIANTS.find((variant) => variant === stored) ?? "a");
  for (const button of document.querySelectorAll<HTMLButtonElement>("#home-variant [data-variant]")) {
    button.addEventListener("click", () => {
      const choice = button.dataset["variant"] ?? "a";
      apply(choice);
      try {
        localStorage.setItem(VARIANT_KEY, choice);
      } catch {
        // private mode: the switch still works for this page load
      }
    });
  }
}

export interface HomeOptions {
  list: HTMLElement;
  errors: HTMLElement | null;
}

export function startHome({ list, errors }: HomeOptions): void {
  installVariantSwitch(list);
  let shown = 0;
  const failed: string[] = [];
  const source = new EventSource("/api/stream/home");
  source.onmessage = (event) => {
    const message = JSON.parse((event as MessageEvent).data as string) as { section: string; snapshot?: RepoSnapshot };
    if (message.section === "done") {
      if (!shown) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No In-flight PRs in any Tracked Repository.";
        list.replaceChildren(empty);
      }
      if (errors) errors.innerHTML = failed.map((failure) => `<p class="muted">could not load ${esc(failure)}</p>`).join("");
      source.close();
      return;
    }
    const snapshot = message.snapshot;
    if (!snapshot) return;
    if (snapshot.error) {
      failed.push(`${snapshot.repo}: ${snapshot.error}`);
      return;
    }
    if (!snapshot.inFlight.length) return;
    if (!shown) list.replaceChildren();
    list.append(repoSection(snapshot));
    shown++;
  };
}
