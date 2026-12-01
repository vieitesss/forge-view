// Home: render at once, then append one section per Tracked Repository as its snapshot
// arrives. A repository gets a section only when it has at least one In-flight PR.

import type { InFlightPR, RepoSnapshot } from "../src/domain.ts";
import { esc } from "./sections.ts";

const PR_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/></svg>';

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
