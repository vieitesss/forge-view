// The Relation Graph's data and its markup, server side. Nodes are the focus Item, every
// Link target, and every cached Item in a Tracked Repository that links to the focus. A
// target the cache does not know is drawn neutral; nothing here ever fetches from GitHub.
// The client (client/graph.ts) lays the nodes out and draws them.

import type { Item, ItemKind, ItemState } from "../github/types.ts";
import { foldRepo, parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";

export interface GraphNode {
  /** `owner/name#number` with the repository folded: the identity, and the hover-card key. */
  id: string;
  /** The repository as written, for the Item page link and the label. */
  repo: string;
  number: number;
  /** Null while the Item is not cached: drawn neutral. */
  kind: ItemKind | null;
  state: ItemState | null;
  title: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  closing: boolean;
}

export interface GraphData {
  focus: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Theme colours live in CSS custom properties (styles.ts), so the graph follows the system theme. */
export const STATE_COLOR: Record<ItemState, string> = { OPEN: "var(--ok)", MERGED: "var(--merged)", CLOSED: "var(--closing)" };
export const FOCUS_COLOR = "var(--focus)";

const nodeId = (repo: string, number: number): string => `${foldRepo(repo)}#${number}`;

export function graphData(store: Store, focus: Item): GraphData {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();

  const node = (repo: string, number: number, known: Item | null): GraphNode => {
    const id = nodeId(repo, number);
    const existing = nodes.get(id);
    if (existing) return existing;
    const made: GraphNode = { id, repo: known?.repo ?? repo, number, kind: known?.kind ?? null, state: known?.state ?? null, title: known?.title ?? "" };
    nodes.set(id, made);
    return made;
  };
  const edge = (source: GraphNode, target: GraphNode, closing: boolean): void => {
    if (source.id === target.id) return;
    const key = `${source.id}->${target.id}`;
    const existing = edges.get(key);
    if (existing) existing.closing ||= closing;
    else edges.set(key, { source: source.id, target: target.id, closing });
  };

  const center = node(focus.repo, focus.number, focus);
  for (const link of focus.links) {
    const known = parseRepo(link.repo) ? store.itemSummary(link.repo, link.number) : null;
    edge(center, node(link.repo, link.number, known), link.closing);
  }
  for (const from of store.incomingLinks(focus.repo, focus.number)) {
    const closing = from.links.some((candidate) => candidate.closing && nodeId(candidate.repo, candidate.number) === center.id);
    edge(node(from.repo, from.number, from), center, closing);
  }
  return { focus: center.id, nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** JSON safe inside a `<script>` element: `<` can never start `</script>` or `<!--`. */
export const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

const swatch = (shape: Child): SafeHtml => html`<svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">${shape}</svg>`;
const dot = (color: string): SafeHtml => html`<i style="background:${color}"></i>`;
const edgeSwatch = (kind: "closing" | "plain"): SafeHtml =>
  html`<svg width="34" height="16" viewBox="0 0 34 16" aria-hidden="true"><line x1="1" y1="8" x2="26" y2="8" class="edge ${kind}"/><path d="M33 8 L25 4 L25 12 Z" class="arrow ${kind}"/></svg>`;

/** A collapsed pill at the graph's top-right; opening it lists the shapes, colours and edges. */
function legend(): SafeHtml {
  return html`<details class="graph-legend"><summary>Legend</summary><div>
    <span>${swatch(html`<circle r="6" style="fill:var(--muted)"/>`)} pull request</span>
    <span>${swatch(html`<rect x="-6" y="-6" width="12" height="12" rx="2" style="fill:var(--muted)"/>`)} issue</span>
    <span>${dot(STATE_COLOR.OPEN)} open</span><span>${dot(STATE_COLOR.MERGED)} merged</span><span>${dot(STATE_COLOR.CLOSED)} closed</span>
    <span>${swatch(html`<circle r="6" style="fill:var(--muted);stroke:${FOCUS_COLOR}" stroke-width="2.5"/>`)} this Item</span>
    <span>${edgeSwatch("closing")} closes</span><span>${edgeSwatch("plain")} mentions</span>
  </div></details>`;
}

export const GRAPH_MAX_HEIGHT = 520;
/** Canvas height in px: 130 + 20 per node (2 nodes 170, 3 nodes 190), up to the cap at 20 nodes. */
const graphHeight = (nodeCount: number): number => Math.min(GRAPH_MAX_HEIGHT, 130 + 20 * nodeCount);

/** The slot's content: the graph canvas with its data, or one muted line when the Item has no Links. */
export function graphSlot(data: GraphData): SafeHtml {
  if (data.edges.length === 0) return html`<p class="muted">No linked Items</p>`;
  // `raw`: HTML-escaping would corrupt the JSON, and `scriptJson` already keeps `<` out of it.
  return html`<div id="graph" style="--graph-h:${graphHeight(data.nodes.length)}px">${legend()}</div><script type="application/json" id="graph-data">${raw(scriptJson(data))}</script>`;
}
