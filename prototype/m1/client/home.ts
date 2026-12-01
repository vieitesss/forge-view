// Home: render at once, then append one section per Tracked Repository as its snapshot
// arrives. A repository gets a section only when it has at least one In-flight PR.

import type { InFlightPR, ItemRef, RepoSnapshot } from "../src/domain.ts";
import { esc } from "./sections.ts";

function itemAnchor(ref: ItemRef, options: { closing?: boolean; showRepo?: boolean } = {}): string {
  const label = `${options.showRepo ? `${ref.repo.split("/")[1] ?? ref.repo}#` : "#"}${ref.number}`;
  return (
    `<a class="item-ref${options.closing ? " closing-link" : ""}" href="/item/${esc(ref.repo)}/${ref.number}" data-gh-item="${esc(ref.id)}">` +
    `${esc(label)} ${esc(ref.title)}${options.closing ? ' <span class="badge closing">closes</span>' : ""}</a>` +
    ` <a class="gh" href="${esc(ref.url)}" target="_blank" rel="noreferrer">↗</a>`
  );
}

function bodyHead(body: string): string {
  // The body is Markdown: strip the leading markers so the preview reads as text.
  const lines = body
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .slice(0, 2)
    .map((line) => line.replace(/^[\s>#*+-]+/, ""))
    .join("\n");
  return lines ? `<div class="pr-body">${esc(lines.slice(0, 240))}</div>` : "";
}

function prCard(entry: InFlightPR): string {
  const links = [...entry.links].sort((a, b) => Number(b.closing) - Number(a.closing));
  return `<div class="pr-card">
  <div class="pr-title">${itemAnchor(entry.item)}</div>
  ${bodyHead(entry.item.body)}
  ${links.length ? `<ul class="links">${links.map((link) => `<li>${itemAnchor(link.target, { closing: link.closing, showRepo: true })}</li>`).join("")}</ul>` : ""}
</div>`;
}

/** One Tracked Repository with In-flight PRs: its own boundary, its name, its way out. */
function repoSection(snapshot: RepoSnapshot): HTMLElement {
  const wrapper = document.createElement("section");
  wrapper.className = "repo-group";
  wrapper.innerHTML = `<h3><a href="/repo/${esc(snapshot.repo)}">${esc(snapshot.repo)}</a>
    <a class="gh" href="${esc(snapshot.url)}" target="_blank" rel="noreferrer">↗ GitHub</a></h3>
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
