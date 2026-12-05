// The Relation Graph's data and its markup, server side. Nodes are the focus Item, every
// Link target, and every cached Item in a Tracked Repository that links to the focus. A
// target the cache does not know is drawn neutral; nothing here ever fetches from GitHub.
// The client (client/graph.ts) lays the nodes out and draws them.

import { LINK_STRENGTH } from "../github/links.ts";
import type { Item, ItemKind, ItemState, Link, LinkKind } from "../github/types.ts";
import { foldRepo, parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { stemPath } from "./client/geometry.ts";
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
  kind: "closing" | "sub-issue" | "mention";
}

export interface GraphData {
  focus: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Theme colours live in CSS custom properties (styles.ts), so the graph follows the system theme. */
export const STATE_COLOR: Record<ItemState, string> = { OPEN: "var(--ok)", MERGED: "var(--merged)", CLOSED: "var(--closing)" };
/** The app icon's ink (styles.ts): the focus Item's fill, so the hub is the darkest thing in the graph. */
export const INK_COLOR = "var(--ink)";

/** Drawn sizes in px. A PR is the icon's rounded square, an Issue its small circle, and the focus Item is the hub. */
export const PR_SIDE = 12;
/** ~22% of the side, as the app icon's rounded square. */
export const PR_RADIUS = 2.6;
export const NODE_RADIUS = 6;
/** 1.5x a PR's side: the focus Item is the hub, whatever its kind. */
export const HUB_RADIUS = 9;
/** Half the sub-issue stem's drawn width at each end: wide at the parent, narrow at the sub-issue. */
export const SUB_ISSUE_PARENT_HALF = 1.8;
export const SUB_ISSUE_CHILD_HALF = 0.45;

const nodeId = (repo: string, number: number): string => `${foldRepo(repo)}#${number}`;

/** The strongest Link in `links` that points at `id`: the one that draws the pair's edge. */
const strongestLinkAt = (links: Link[], id: string): Link | null =>
  links.reduce<Link | null>((found, link) => {
    if (nodeId(link.repo, link.number) !== id) return found;
    return found === null || LINK_STRENGTH[link.kind] > LINK_STRENGTH[found.kind] ? link : found;
  }, null);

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
  // One edge per unordered pair of Items: a Link and its counterpart are the same relation seen
  // from both sides, so the pair's strongest relation is the edge. A Closing Link points away from
  // the Item that closes; a sub-issue relation always points from the parent to the sub-issue.
  // Two Links of the same strength keep the first, which is the focus Item's own.
  const edge = (from: GraphNode, to: GraphNode, kind: GraphEdge["kind"]): void => {
    if (from.id === to.id) return;
    const key = from.id < to.id ? `${from.id}<->${to.id}` : `${to.id}<->${from.id}`;
    const existing = edges.get(key);
    if (existing === undefined) edges.set(key, { source: from.id, target: to.id, kind });
    else if (LINK_STRENGTH[kind] > LINK_STRENGTH[existing.kind]) {
      existing.source = from.id;
      existing.target = to.id;
      existing.kind = kind;
    }
  };

  /** The edge one Link draws: a parent Link points the other way, at the sub-issue. */
  const linked = (holder: GraphNode, other: GraphNode, kind: LinkKind): void =>
    kind === "parent" ? edge(other, holder, "sub-issue") : edge(holder, other, kind === "mention" ? "mention" : kind);

  const center = node(focus.repo, focus.number, focus);
  for (const link of focus.links) {
    const known = parseRepo(link.repo) ? store.itemSummary(link.repo, link.number) : null;
    linked(center, node(link.repo, link.number, known), link.kind);
  }
  for (const from of store.incomingLinks(focus.repo, focus.number)) {
    const link = strongestLinkAt(from.links, center.id);
    if (link !== null) linked(node(from.repo, from.number, from), center, link.kind);
  }
  return { focus: center.id, nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** JSON safe inside a `<script>` element: `<` can never start `</script>` or `<!--`. */
export const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

/** A shape at its drawn size: the swatches are 1:1 with the graph, so the legend is the graph's own language. */
const swatch = (size: number, shape: Child): SafeHtml =>
  html`<svg width="${size}" height="${size}" viewBox="${-size / 2} ${-size / 2} ${size} ${size}" aria-hidden="true">${shape}</svg>`;
const dot = (color: string): SafeHtml => html`<i style="background:${color}"></i>`;
/**
 * The legend's stems, 1:1 with the graph's: a Link that closes is the thick flared stem, a
 * sub-issue the hollow taper the canvas draws, a mention a thin dashed line. No arrowheads.
 */
const stemSwatch = (kind: GraphEdge["kind"]): SafeHtml => {
  // The swatch's line runs from one end to the other, so each end passes its own half width as the
  // radius: no node there, and nothing left for a flare to draw.
  const stem = kind === "sub-issue"
    ? html`<path class="edge sub-issue" d="${stemPath(
        { x: 1, y: 8 },
        { x: 33, y: 8 },
        { radius: SUB_ISSUE_PARENT_HALF, half: SUB_ISSUE_PARENT_HALF, flared: false },
        { radius: SUB_ISSUE_CHILD_HALF, half: SUB_ISSUE_CHILD_HALF, flared: false },
      )}"/>`
    : html`<line x1="1" y1="8" x2="33" y2="8" class="edge ${kind}"/>`;
  return html`<svg width="34" height="16" viewBox="0 0 34 16" aria-hidden="true">${stem}</svg>`;
};

/** A collapsed pill at the graph's top-right; opening it lists the shapes, colours and stems. */
function legend(): SafeHtml {
  return html`<details class="graph-legend"><summary>Legend</summary><div>
    <span>${swatch(PR_SIDE, html`<rect x="${-PR_SIDE / 2}" y="${-PR_SIDE / 2}" width="${PR_SIDE}" height="${PR_SIDE}" rx="${PR_RADIUS}" style="fill:var(--muted)"/>`)} pull request</span>
    <span>${swatch(NODE_RADIUS * 2, html`<circle r="${NODE_RADIUS}" style="fill:var(--muted)"/>`)} issue</span>
    <span>${dot(STATE_COLOR.OPEN)} open</span><span>${dot(STATE_COLOR.MERGED)} merged</span><span>${dot(STATE_COLOR.CLOSED)} closed</span>
    <span>${swatch(HUB_RADIUS * 2 + 2, html`<circle r="${HUB_RADIUS}" style="fill:${INK_COLOR}"/>`)} this Item</span>
    <span>${stemSwatch("closing")} closes</span><span>${stemSwatch("sub-issue")} sub-issue</span><span>${stemSwatch("mention")} mentions</span>
  </div></details>`;
}

/** The label's baseline under its node: `#123` at 11px, hanging `LABEL_GAP` below the fill's edge. */
export const LABEL_GAP = 13;
/** 11px type descends about this far under its baseline, so a label ends here. */
const LABEL_DESCENT = 3;

/**
 * The canvas height that fits a laid-out graph: from the topmost fill to the lowest label, plus a
 * margin above and below.
 */
export function fittedHeight(nodes: readonly { y: number; radius: number }[], margins: { top: number; bottom: number }): number {
  let top = Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    top = Math.min(top, node.y - node.radius);
    bottom = Math.max(bottom, node.y + node.radius + LABEL_GAP + LABEL_DESCENT);
  }
  return Math.ceil(bottom - top) + margins.top + margins.bottom;
}

export const GRAPH_MAX_HEIGHT = 520;
/**
 * Canvas height in px before the client fits the canvas to its layout (client/graph.ts): this only
 * sizes the first paint. The settled layout packs its nodes into a disc, so its fitted height grows
 * with the square root of their number — about 70px at 2 nodes, 215 at 20, 305 at 60 — far less than
 * one row per node; estimating that keeps the page below almost still instead of jumping by a band.
 */
const graphHeight = (nodeCount: number): number => Math.min(GRAPH_MAX_HEIGHT, Math.round(40 + 33 * Math.sqrt(nodeCount)));

/** The slot's content: the graph canvas with its data, or one muted line when the Item has no Links. */
export function graphSlot(data: GraphData): SafeHtml {
  if (data.edges.length === 0) return html`<p class="muted">No linked Items</p>`;
  // `raw`: HTML-escaping would corrupt the JSON, and `scriptJson` already keeps `<` out of it.
  return html`<div id="graph" style="--graph-h:${graphHeight(data.nodes.length)}px">${legend()}</div><script type="application/json" id="graph-data">${raw(scriptJson(data))}</script>`;
}
