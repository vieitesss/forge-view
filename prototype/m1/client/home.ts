// Home: render at once, then append one section per Tracked Repository as its snapshot
// arrives. A repository gets a section only when it has at least one In-flight PR.

import type { InFlightPR, RepoSnapshot } from "../src/domain.ts";
import { esc } from "./sections.ts";

/** One In-flight PR as one line: its number and title, both linking to its Item page. */
function prCard(entry: InFlightPR): string {
  const ref = entry.item;
  return `<div class="pr-card"><div class="pr-title"><a class="item-ref" href="/item/${esc(ref.repo)}/${ref.number}" data-gh-item="${esc(ref.id)}">#${ref.number} ${esc(ref.title)}</a></div></div>`;
}

/** One Tracked Repository with In-flight PRs: its own boundary, its name, its way out. */
function repoSection(snapshot: RepoSnapshot): HTMLElement {
  const wrapper = document.createElement("section");
  wrapper.className = "repo-group";
  wrapper.innerHTML = `<h2><a href="/repo/${esc(snapshot.repo)}">${esc(snapshot.repo)}</a>
    <a class="gh" href="${esc(snapshot.url)}" target="_blank" rel="noreferrer">↗ GitHub</a></h2>
    ${snapshot.inFlight.map(prCard).join("")}`;
  return wrapper;
}

export interface HomeOptions {
  list: HTMLElement;
  errors: HTMLElement | null;
}

export function startHome({ list, errors }: HomeOptions): void {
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
