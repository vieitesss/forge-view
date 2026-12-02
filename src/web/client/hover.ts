// Hover card for any Item reference: title, state, repo, first lines of the body, read from
// the server's cache. One request per Item, ever, per page load.

import type { Item } from "../../github/types.ts";
import { authorMarkup } from "./avatar.ts";

type Summary = Pick<Item, "repo" | "number" | "kind" | "title" | "state" | "author" | "body">;

const summaries = new Map<string, Promise<Summary | null>>();

function load(id: string): Promise<Summary | null> {
  const hit = summaries.get(id);
  if (hit) return hit;
  const [repo, number] = id.split("#");
  const request = fetch(`/api/item/${repo}/${number}`)
    .then((response) => (response.ok ? (response.json() as Promise<Summary>) : null))
    .catch(() => null);
  summaries.set(id, request);
  return request;
}

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

let card: HTMLDivElement | null = null;
let pending: string | null = null;

function cardElement(): HTMLDivElement {
  if (!card) {
    card = document.createElement("div");
    card.className = "hover-card";
    document.body.append(card);
  }
  return card;
}

/** The card's metadata line: repo#n · kind · the author's avatar (the name is in its title). */
export const cardMeta = (summary: Summary): string =>
  `<div class="meta">${esc(summary.repo)}#${summary.number} · ${esc(summary.kind)} · ${authorMarkup(summary.author)}</div>`;

export function hideItemCard(): void {
  pending = null;
  card?.classList.remove("on");
}

/** Show the card for `id` at viewport coordinates (x, y). */
export async function showItemCard(id: string, x: number, y: number): Promise<void> {
  pending = id;
  const element = cardElement();
  element.innerHTML = `<div class="meta">${esc(id)}</div>`;
  element.style.left = `${Math.min(x + 12, window.innerWidth - 440)}px`;
  element.style.top = `${Math.min(y + 14, window.innerHeight - 220)}px`;
  element.classList.add("on");
  const summary = await load(id);
  if (pending !== id) return;
  if (!summary) {
    element.innerHTML = `<div class="meta">${esc(id)}</div><div class="muted">not in the cache</div>`;
    return;
  }
  element.innerHTML =
    `<div class="head"><span class="badge state-${esc(summary.state.toLowerCase())}">${esc(summary.state.toLowerCase())}</span>` +
    `<span>${esc(summary.title)}</span></div>` +
    cardMeta(summary) +
    `<pre>${esc(summary.body.split("\n").slice(0, 6).join("\n").slice(0, 420)) || "no body"}</pre>`;
}

/** Delegated hover for any element carrying data-gh-item (Item refs, list rows, cards). */
export function installHoverCards(): void {
  document.addEventListener("mouseover", (event) => {
    const target = (event.target as Element | null)?.closest?.("[data-gh-item]") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset["ghItem"];
    if (!id || id === pending) return;
    const box = target.getBoundingClientRect();
    void showItemCard(id, box.left, box.bottom);
  });
  document.addEventListener("mouseout", (event) => {
    const target = (event.target as Element | null)?.closest?.("[data-gh-item]") as HTMLElement | null;
    const next = (event as MouseEvent).relatedTarget as Element | null;
    if (target && !target.contains(next)) hideItemCard();
  });
  window.addEventListener("scroll", hideItemCard, { passive: true });
}
