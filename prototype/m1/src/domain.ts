// Domain types and the one place that turns text into Links.
// Vocabulary comes from GLOSSARY.md: Tracked Repository, Item, In-flight PR, Link,
// Closing Link, Relation Graph.

export type ItemKind = "pr" | "issue";
export type ItemState = "OPEN" | "CLOSED" | "MERGED";

/** A reference to an Item in a Tracked Repository. `id` is `owner/repo#number`. */
export interface ItemRef {
  id: string;
  repo: string;
  number: number;
  kind: ItemKind;
  title: string;
  state: ItemState;
  url: string;
  author: string | null;
  authorUrl: string | null;
  /** Body text, capped. Item pages fetch the uncapped body themselves. */
  body: string;
  updatedAt: string | null;
}

/** A Link from one Item to another. A Closing Link means "closes", the rest "relates to". */
export interface Link {
  closing: boolean;
  target: ItemRef;
}

export interface InFlightPR {
  item: ItemRef;
  links: Link[];
}

export interface RepoSnapshot {
  repo: string;
  url: string;
  inFlight: InFlightPR[];
  /** Every open PR in the repository, whatever its author. */
  openPRs: ItemRef[];
  openIssues: ItemRef[];
  /** PRs merged in the last 30 days. */
  recentlyMerged: ItemRef[];
  /** Issues closed in the last 30 days. */
  recentlyClosed: ItemRef[];
  /** Milliseconds spent fetching this repository. */
  ms: number;
  error?: string;
}

export const itemId = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/** A Relation Graph: Items as nodes, Links as edges. */
export interface GraphNode {
  id: string;
  label: string;
  repo: string;
  kind: ItemKind;
  state: ItemState;
  title: string;
  url: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  closing: boolean;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** The Item the graph is about; drawn highlighted. */
  focus?: string;
}

/** Node fill by Item state, shared by the graph and its legend (GitHub's own state hues). */
export const STATE_COLOR: Record<ItemState, string> = { OPEN: "#3fb950", MERGED: "#a371f7", CLOSED: "#f85149" };
/** The ring round the focused node: a theme colour, defined in html.ts. */
export const FOCUS_COLOR = "var(--focus)";

/** One changed file of a pull request, as the Item page renders it. */
export interface ChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

function nodeOf(ref: ItemRef): GraphNode {
  return { id: ref.id, label: `#${ref.number}`, repo: ref.repo, kind: ref.kind, state: ref.state, title: ref.title, url: ref.url };
}

/** Nodes for every Item in `roots` plus one hop of their Links. */
export function buildGraph(roots: Array<{ item: ItemRef; links: Link[] }>, extras: ItemRef[] = []): GraphData {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const { item, links } of roots) {
    nodes.set(item.id, nodeOf(item));
    for (const link of links) {
      nodes.set(link.target.id, nodeOf(link.target));
      edges.set(`${item.id}->${link.target.id}`, { source: item.id, target: link.target.id, closing: link.closing });
    }
  }
  for (const extra of extras) nodes.set(extra.id, nodeOf(extra));
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** GitHub text may contain Links as `#12`, `owner/repo#12` or a full GitHub URL. */
const LINK_PATTERN =
  /(?:https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+))|(?:([\w.-]+)\/([\w.-]+)#(\d+))|(?:#(\d+))/g;

/**
 * All Links in a body, except references to the Item itself.
 * This is a plain text scan on purpose: the prototype is testing whether the
 * resulting Links are useful, not whether the parser is exhaustive.
 */
export function parseLinks(body: string, repo: string, selfNumber: number): Array<{ repo: string; number: number }> {
  const found = new Map<string, { repo: string; number: number }>();
  for (const match of body.matchAll(LINK_PATTERN)) {
    const [, urlOwner, urlRepo, urlNumber, shortOwner, shortRepo, shortNumber, bareNumber] = match;
    const linkRepo = urlOwner && urlRepo ? `${urlOwner}/${urlRepo}` : shortOwner && shortRepo ? `${shortOwner}/${shortRepo}` : repo;
    const number = Number(urlNumber ?? shortNumber ?? bareNumber);
    if (!Number.isFinite(number) || number <= 0) continue;
    if (linkRepo.toLowerCase() === repo.toLowerCase() && number === selfNumber) continue;
    found.set(itemId(linkRepo, number), { repo: linkRepo, number });
  }
  return [...found.values()];
}
