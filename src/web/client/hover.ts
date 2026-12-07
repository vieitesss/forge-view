// Hover card for any Item reference: title, state, repo, first lines of the body, read from
// the server's cache. One request per Item, ever, per page load.

import type { Item } from "../../github/types.ts";
import { itemBadge } from "../badge.ts";
import { html, type SafeHtml } from "../html.ts";
import { authorMarkup } from "./avatar.ts";
import { parseItemRef } from "./item-ref.ts";

type Summary = Pick<Item, "repo" | "number" | "kind" | "title" | "state" | "isDraft" | "author" | "body">;

const summaries = new Map<string, Promise<Summary | null>>();

function load(id: string): Promise<Summary | null> {
  const hit = summaries.get(id);
  if (hit) return hit;
  const ref = parseItemRef(id);
  const request = ref
    ? fetch(`/api/item/${ref.repo}/${ref.number}`)
        .then((response) => (response.ok ? (response.json() as Promise<Summary>) : null))
        .catch(() => null)
    : Promise.resolve(null);
  summaries.set(id, request);
  return request;
}

let card: HTMLDivElement | null = null;
let pending: string | null = null;
let suppressed = false;

function cardElement(): HTMLDivElement {
  if (!card) {
    card = document.createElement("div");
    card.className = "hover-card";
    document.body.append(card);
  }
  return card;
}

/** The card's metadata line: repo#n · kind · the author's avatar (the name is in its title). */
export const cardMeta = (summary: Summary): SafeHtml =>
  html`<div class="meta">${summary.repo}#${summary.number} · ${summary.kind} · ${authorMarkup(summary.author)}</div>`;

export function hideItemCard(): void {
  pending = null;
  card?.classList.remove("on");
}

/**
 * Hold the card down while something else owns the pointer, as a node drag does: hovering mid-drag
 * must not raise it. Releasing leaves it hidden until the next hover.
 */
export function suppressItemCard(on: boolean): void {
  suppressed = on;
  if (on) hideItemCard();
}

/** Show the card for `id` at viewport coordinates (x, y). */
export async function showItemCard(id: string, x: number, y: number): Promise<void> {
  pending = id;
  const element = cardElement();
  element.innerHTML = String(html`<div class="meta">${id}</div>`);
  element.style.left = `${Math.min(x + 12, window.innerWidth - 440)}px`;
  element.style.top = `${Math.min(y + 14, window.innerHeight - 220)}px`;
  element.classList.add("on");
  const summary = await load(id);
  if (pending !== id) return;
  if (!summary) {
    element.innerHTML = String(html`<div class="meta">${id}</div><div class="muted">not in the cache</div>`);
    return;
  }
  const body = summary.body.split("\n").slice(0, 6).join("\n").slice(0, 420);
  element.innerHTML = String(
    html`<div class="head">${itemBadge(summary)}<span>${summary.title}</span></div>${cardMeta(summary)}<pre>${body || "no body"}</pre>`,
  );
}

/** Delegated hover for any element carrying data-gh-item (Item refs, list rows, cards). */
export function installHoverCards(): void {
  document.addEventListener("mouseover", (event) => {
    const target = (event.target as Element | null)?.closest?.("[data-gh-item]") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset["ghItem"];
    if (!id || id === pending || suppressed) return;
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
