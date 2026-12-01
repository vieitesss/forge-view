// Home: render at once, then fill in each Tracked Repository as its snapshot arrives.

import { buildGraph, type InFlightPR, type ItemRef, type RepoSnapshot } from "../src/domain.ts";
import { mountGraph } from "./graph.ts";

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

function itemAnchor(ref: ItemRef, options: { closing?: boolean; showRepo?: boolean } = {}): string {
  const label = `${options.showRepo ? `${ref.repo.split("/")[1] ?? ref.repo}#` : "#"}${ref.number}`;
  return (
    `<a class="item-ref${options.closing ? " closing-link" : ""}" href="/item/${esc(ref.repo)}/${ref.number}" data-gh-item="${esc(ref.id)}">` +
    `${esc(label)} ${esc(ref.title)}${options.closing ? ' <span class="badge closing">closes</span>' : ""}</a>` +
    ` <a class="gh" href="${esc(ref.url)}" target="_blank" rel="noreferrer">↗</a>`
  );
}

function bodyHead(body: string): string {
  const lines = body.split("\n").filter((line) => line.trim().length > 0).slice(0, 2).join("\n");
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

function repoGroup(snapshot: RepoSnapshot): HTMLElement {
  const wrapper = document.createElement("section");
  wrapper.className = "repo-group";
  if (snapshot.error) {
    wrapper.innerHTML = `<h3><a href="/repo/${esc(snapshot.repo)}">${esc(snapshot.repo)}</a> <span class="badge state-closed">error</span></h3>
      <pre class="body">${esc(snapshot.error)}</pre>`;
    return wrapper;
  }
  wrapper.innerHTML = `<h3><a href="/repo/${esc(snapshot.repo)}">${esc(snapshot.repo)}</a>
    <span class="badge">${snapshot.inFlight.length} In-flight</span>
    <span class="muted">${snapshot.ms} ms</span>
    <a class="gh" href="https://github.com/${esc(snapshot.repo)}" target="_blank" rel="noreferrer">↗</a></h3>
    ${snapshot.inFlight.length ? snapshot.inFlight.map(prCard).join("") : '<p class="muted">no open PRs authored by you</p>'}`;
  return wrapper;
}

export interface HomeOptions {
  list: HTMLElement;
  graph: HTMLElement;
  footer: HTMLElement | null;
  status: HTMLElement | null;
}

export function startHome(options: HomeOptions): void {
  const view = mountGraph(options.graph, options.footer, { nodes: [], edges: [] });
  const snapshots: RepoSnapshot[] = [];
  options.list.replaceChildren();
  if (options.status) options.status.textContent = "0 / 7 Tracked Repositories · streaming";

  const source = new EventSource("/api/stream/home");
  source.addEventListener("repo", (event) => {
    const snapshot = JSON.parse((event as MessageEvent).data) as RepoSnapshot;
    snapshots.push(snapshot);
    options.list.append(repoGroup(snapshot));
    view.setData(buildGraph(snapshots.flatMap((item) => item.inFlight)));
    if (options.status) {
      const inflight = snapshots.reduce((total, item) => total + item.inFlight.length, 0);
      options.status.textContent = `${snapshots.length} repo(s) in · ${inflight} In-flight PR(s) · ${snapshots.reduce((total, item) => total + item.ms, 0)} ms of GitHub`;
    }
  });
  source.addEventListener("done", (event) => {
    const done = JSON.parse((event as MessageEvent).data) as { ms: number; ghCalls: number; cacheHits: number };
    if (options.status) {
      options.status.textContent = `${snapshots.length} repos · ${done.ms} ms total · ${done.ghCalls} gh call(s) · ${done.cacheHits} cache hit(s)`;
    }
    source.close();
  });
  source.addEventListener("error", () => {
    if (options.status && source.readyState === EventSource.CLOSED) options.status.textContent = "stream closed";
  });
}
