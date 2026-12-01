// GitHub reads shaped as the prototype's screens need them.
// Every Tracked Repository costs one GraphQL request for its snapshot (plus at most one
// batched request to resolve Links that point outside it). Item detail is a separate,
// on-demand read: comments, review threads, checks and the diff are only fetched when an
// Item page is opened.

import { RECENT_DAYS } from "./config.ts";
import { buildGraph, itemId, parseLinks, type GraphData, type ItemRef, type ItemState, type Link } from "./domain.ts";
import { cached, graphql, rest, viewerLogin } from "./gh.ts";

const BODY_CAP = 1200;

const REF_FIELDS = "number title state url updatedAt author { login url }";
const ITEM_FIELDS = `${REF_FIELDS} bodyText repository { nameWithOwner }`;

const SNAPSHOT_QUERY = `
query Snapshot($owner: String!, $name: String!, $q: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    url
    openIssues: issues(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${REF_FIELDS} }
    }
    openPRs: pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${REF_FIELDS} }
    }
    merged: pullRequests(states: MERGED, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${REF_FIELDS} mergedAt }
    }
    closed: issues(states: CLOSED, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${REF_FIELDS} closedAt }
    }
  }
  search(query: $q, type: ISSUE, first: 30) {
    nodes {
      ... on PullRequest {
        ${ITEM_FIELDS}
        closingIssuesReferences(first: 20) {
          nodes { ${REF_FIELDS} repository { nameWithOwner } }
        }
      }
    }
  }
}`;

const PR_DETAIL_QUERY = `
query PR($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${ITEM_FIELDS}
      isDraft
      createdAt
      mergedAt
      additions
      deletions
      changedFiles
      statusCheckRollup {
        state
        contexts(first: 30) {
          nodes {
            __typename
            ... on CheckRun { name status conclusion detailsUrl }
            ... on StatusContext { context state targetUrl }
          }
        }
      }
      comments(first: 50) {
        totalCount
        nodes { author { login url } bodyText createdAt url }
      }
      reviewThreads(first: 30) {
        totalCount
        nodes {
          isResolved
          isOutdated
          comments(first: 10) {
            nodes { author { login url } bodyText path line createdAt url }
          }
        }
      }
      closingIssuesReferences(first: 20) {
        nodes { ${REF_FIELDS} repository { nameWithOwner } }
      }
    }
  }
}`;

const ISSUE_DETAIL_QUERY = `
query Issue($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      ${ITEM_FIELDS}
      createdAt
      closedAt
      comments(first: 50) {
        totalCount
        nodes { author { login url } bodyText createdAt url }
      }
    }
  }
}`;

const REPO_GRAPH_QUERY = `
query RepoGraph($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    openIssues: issues(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${ITEM_FIELDS} }
    }
    openPRs: pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        ${ITEM_FIELDS}
        closingIssuesReferences(first: 20) {
          nodes { ${ITEM_FIELDS} }
        }
      }
    }
  }
}`;

const INBOUND_QUERY = `
query Inbound($q: String!) {
  search(query: $q, type: ISSUE, first: 20) {
    nodes { ... on PullRequest { ${ITEM_FIELDS} } }
  }
}`;

interface RawRef {
  number: number;
  title: string;
  state: ItemState;
  url: string;
  updatedAt?: string | null;
  author?: { login: string; url: string } | null;
  bodyText?: string | null;
  repository?: { nameWithOwner: string } | null;
}

interface RawPR extends RawRef {
  closingIssuesReferences?: { nodes: RawRef[] } | null;
}

interface Comment {
  author: string | null;
  authorUrl: string | null;
  body: string;
  createdAt: string;
  url: string;
  path?: string | null;
  line?: number | null;
}

export interface Check {
  name: string;
  state: string;
  url: string | null;
}

export interface ChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

export interface ItemDetail {
  item: ItemRef;
  body: string;
  comments: Comment[];
  commentCount: number;
  reviewThreads: Array<{ resolved: boolean; outdated: boolean; comments: Comment[] }>;
  checks: { state: string; contexts: Check[] } | null;
  files: ChangedFile[] | null;
  diffStat: { additions: number; deletions: number; changedFiles: number } | null;
  links: Link[];
  incoming: ItemRef[];
}

/** Items already seen in this process, so a hover card costs no GitHub request. */
const summaries = new Map<string, { at: number; ref: ItemRef }>();
const SUMMARY_TTL_MS = 60_000;

function remember(ref: ItemRef): ItemRef {
  // Only Items whose body we already read are worth reusing: the hover card needs the
  // body, and a snapshot's list entries do not carry one.
  if (ref.body) summaries.set(ref.id, { at: Date.now(), ref });
  return ref;
}

function recall(id: string): ItemRef | null {
  const hit = summaries.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > SUMMARY_TTL_MS) return null;
  return hit.ref;
}

function kindOf(url: string): "pr" | "issue" {
  return url.includes("/pull/") ? "pr" : "issue";
}

function toRef(raw: RawRef, fallbackRepo: string): ItemRef {
  const repo = raw.repository?.nameWithOwner ?? fallbackRepo;
  return remember({
    id: itemId(repo, raw.number),
    repo,
    number: raw.number,
    kind: kindOf(raw.url),
    title: raw.title,
    state: raw.state,
    url: raw.url,
    author: raw.author?.login ?? null,
    authorUrl: raw.author?.url ?? null,
    body: (raw.bodyText ?? "").slice(0, BODY_CAP),
    updatedAt: raw.updatedAt ?? null,
  });
}

export function splitRepo(repo: string): [string, string] {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`not a Tracked Repository: ${repo}`);
  return [owner, name];
}

const NAME_OK = /^[\w.-]+$/;

interface Target {
  owner: string;
  name: string;
  number: number;
}

const aliasOf = (target: Target, index: number): string =>
  `t${index}: repository(owner: "${target.owner}", name: "${target.name}") { issueOrPullRequest(number: ${target.number}) {` +
  ` __typename ... on Issue { ${ITEM_FIELDS} } ... on PullRequest { ${ITEM_FIELDS} } } }`;

/** One GraphQL document for a batch of targets. A target that does not exist fails all of it. */
async function fetchAliases(batch: Target[]): Promise<Array<{ target: Target; raw: RawRef | null }>> {
  const data = await graphql<Record<string, { issueOrPullRequest: RawRef | null } | null>>(
    `query { ${batch.map(aliasOf).join("\n")} }`,
  );
  return batch.map((target, index) => ({ target, raw: data[`t${index}`]?.issueOrPullRequest ?? null }));
}

/**
 * Resolve one batch. A body can name a Repository or a number that does not exist
 * ("owner/repo#12" in docs), and GitHub fails the whole document for it, so a failing
 * batch is halved — twice — until the targets that do exist are found. Anything still
 * failing at five targets is plain text, not an Item.
 */
async function resolveBatch(batch: Target[], sink: ItemRef[], depth = 0): Promise<void> {
  let rows: Array<{ target: Target; raw: RawRef | null }>;
  try {
    rows = await cached(`enrich:${batch.map((t) => `${t.owner}/${t.name}#${t.number}`).join(",")}`, () =>
      fetchAliases(batch),
    );
  } catch {
    if (depth === 2 || batch.length === 1) return;
    const size = depth === 0 ? 10 : 5;
    const halves: Target[][] = [];
    for (let start = 0; start < batch.length; start += size) halves.push(batch.slice(start, start + size));
    await Promise.all(halves.map((half) => resolveBatch(half, sink, depth + 1)));
    return;
  }
  for (const { target, raw } of rows) if (raw) sink.push(toRef(raw, `${target.owner}/${target.name}`));
}

/** Batched resolution of Link targets: one GraphQL document per 20 targets, all at once. */
async function enrich(targets: Array<{ repo: string; number: number }>): Promise<ItemRef[]> {
  const usable = targets.flatMap((t) => {
    const [owner, name] = t.repo.split("/");
    if (!owner || !name || !NAME_OK.test(owner) || !NAME_OK.test(name) || t.number <= 0) return [];
    return [{ owner, name, number: t.number }];
  });
  const refs: ItemRef[] = [];
  const batches: Target[][] = [];
  for (let start = 0; start < usable.length; start += 20) batches.push(usable.slice(start, start + 20));
  await Promise.all(batches.map((batch) => resolveBatch(batch, refs)));
  return refs;
}

/** Resolve Link targets to Items, reusing anything already in memory. */
async function resolveTargets(
  targets: Array<{ repo: string; number: number }>,
  known: Map<string, ItemRef>,
): Promise<Map<string, ItemRef>> {
  const out = new Map<string, ItemRef>();
  const missing: Array<{ repo: string; number: number }> = [];
  for (const target of targets) {
    const id = itemId(target.repo, target.number);
    const ref = known.get(id) ?? recall(id);
    if (ref) out.set(id, ref);
    else if (!missing.some((m) => itemId(m.repo, m.number) === id)) missing.push(target);
  }
  if (missing.length) for (const ref of await enrich(missing)) out.set(ref.id, ref);
  return out;
}

function linksOf(item: ItemRef, body: string, closingRefs: ItemRef[], known: Map<string, ItemRef>): Link[] {
  const links = new Map<string, Link>();
  for (const target of closingRefs) links.set(target.id, { closing: true, target });
  for (const target of parseLinks(body, item.repo, item.number)) {
    const ref = known.get(itemId(target.repo, target.number)) ?? recall(itemId(target.repo, target.number));
    if (!ref || ref.id === item.id) continue;
    const existing = links.get(ref.id);
    links.set(ref.id, { closing: existing?.closing ?? false, target: ref });
  }
  return [...links.values()];
}

/** One Tracked Repository: open Issues, In-flight PRs with Links, and the last 30 days. */
export async function repoSnapshot(repo: string): Promise<import("./domain.ts").RepoSnapshot> {
  const started = performance.now();
  const login = await viewerLogin();
  const [owner, name] = splitRepo(repo);
  try {
    const data = await cached(`snapshot:${repo}:${login}`, () =>
      graphql<{
        repository: {
          nameWithOwner: string;
          url: string;
          openIssues: { nodes: RawRef[] };
          openPRs: { nodes: RawRef[] };
          merged: { nodes: Array<RawRef & { mergedAt: string | null }> };
          closed: { nodes: Array<RawRef & { closedAt: string | null }> };
        } | null;
        search: { nodes: Array<RawPR | null> };
      }>(SNAPSHOT_QUERY, {
        owner,
        name,
        q: `repo:${repo} is:pr is:open author:${login} sort:updated`,
      }),
    );

    const repository = data.repository;
    if (!repository) throw new Error(`${repo} not found or not visible to this token`);

    const openIssues = repository.openIssues.nodes.map((raw) => toRef(raw, repo));
    const openPRs = repository.openPRs.nodes.map((raw) => toRef(raw, repo));
    const known = new Map<string, ItemRef>(openIssues.map((ref) => [ref.id, ref]));
    for (const ref of openPRs) known.set(ref.id, ref);
    const mergedRefs = repository.merged.nodes.map((raw) => ({ ...toRef(raw, repo), at: raw.mergedAt }));
    const closedRefs = repository.closed.nodes.map((raw) => ({ ...toRef(raw, repo), at: raw.closedAt }));
    for (const ref of [...mergedRefs, ...closedRefs]) known.set(ref.id, ref);

    const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
    const recent = (at: string | null | undefined) => Boolean(at) && Date.parse(at as string) >= cutoff;

    const prs = data.search.nodes.filter((node): node is RawPR => Boolean(node));
    const inFlight = prs.map((pr) => {
      const item = toRef(pr, repo);
      const closingRefs = (pr.closingIssuesReferences?.nodes ?? []).map((raw) => toRef(raw, repo));
      for (const ref of closingRefs) known.set(ref.id, ref);
      return { item, pr, closingRefs };
    });

    // Link targets that are outside the data we already hold cost one batched request.
    const wants = inFlight.flatMap(({ item, pr }) => parseLinks(pr.bodyText ?? "", repo, item.number));
    const resolved = await resolveTargets(wants, known);

    const byId = new Map<string, ItemRef>(known);
    for (const [id, ref] of resolved) byId.set(id, ref);

    return {
      repo: repository.nameWithOwner,
      url: repository.url,
      inFlight: inFlight.map(({ item, pr, closingRefs }) => ({
        item,
        links: linksOf(item, pr.bodyText ?? "", closingRefs, byId),
      })),
      openIssues,
      openPRs,
      recentlyMerged: mergedRefs.filter((ref) => recent(ref.at)).map(({ at: _at, ...ref }) => ref),
      recentlyClosed: closedRefs.filter((ref) => recent(ref.at)).map(({ at: _at, ...ref }) => ref),
      ms: Math.round(performance.now() - started),
    };
  } catch (error) {
    return {
      repo,
      url: `https://github.com/${repo}`,
      inFlight: [],
      openPRs: [],
      openIssues: [],
      recentlyMerged: [],
      recentlyClosed: [],
      ms: Math.round(performance.now() - started),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * The Relation Graph of one Tracked Repository: its open PRs and open Issues, the Links
 * among them, and one hop out to Linked Items. Bodies are read here — never on Home — so
 * Home's stream stays small.
 */
export async function repoGraph(repo: string): Promise<GraphData> {
  const [owner, name] = splitRepo(repo);
  const data = await cached(`repo-graph:${repo}`, () =>
    graphql<{ repository: { openIssues: { nodes: RawRef[] }; openPRs: { nodes: RawPR[] } } | null }>(REPO_GRAPH_QUERY, {
      owner,
      name,
    }),
  );
  const repository = data.repository;
  if (!repository) return { nodes: [], edges: [] };

  const entries = [
    ...repository.openIssues.nodes.map((raw) => ({ raw, closing: [] as ItemRef[] })),
    ...repository.openPRs.nodes.map((raw) => ({
      raw,
      closing: (raw.closingIssuesReferences?.nodes ?? []).map((ref) => toRef(ref, ref.repository?.nameWithOwner ?? repo)),
    })),
  ].map(({ raw, closing }) => ({ item: toRef(raw, repo), body: raw.bodyText ?? "", closing }));

  const known = new Map<string, ItemRef>();
  for (const entry of entries) {
    known.set(entry.item.id, entry.item);
    for (const ref of entry.closing) known.set(ref.id, ref);
  }
  const wants = entries.flatMap((entry) => parseLinks(entry.body, repo, entry.item.number));
  for (const [id, ref] of await resolveTargets(wants, known)) known.set(id, ref);

  return buildGraph(entries.map(({ item, body, closing }) => ({ item, links: linksOf(item, body, closing, known) })));
}

function toComment(raw: { author?: { login: string; url: string } | null; bodyText: string; createdAt: string; url: string; path?: string | null; line?: number | null }): Comment {
  return {
    author: raw.author?.login ?? null,
    authorUrl: raw.author?.url ?? null,
    body: raw.bodyText ?? "",
    createdAt: raw.createdAt,
    url: raw.url,
    path: raw.path ?? null,
    line: raw.line ?? null,
  };
}

function checkContexts(nodes: Array<Record<string, unknown>>): Check[] {
  return nodes.map((node) => {
    if (node["__typename"] === "CheckRun") {
      return {
        name: String(node["name"] ?? "check"),
        state: `${node["status"] ?? ""} ${node["conclusion"] ?? ""}`.trim().toLowerCase() || "unknown",
        url: (node["detailsUrl"] as string | null) ?? null,
      };
    }
    return {
      name: String(node["context"] ?? "status"),
      state: String(node["state"] ?? "").toLowerCase() || "unknown",
      url: (node["targetUrl"] as string | null) ?? null,
    };
  });
}

/** Everything an Item page shows. Diff and checks are only read here. */
export async function itemDetail(repo: string, number: number, kind: "pr" | "issue"): Promise<ItemDetail> {
  const [owner, name] = splitRepo(repo);
  const linksIn = await (kind === "pr"
    ? graphql<{ repository: { pullRequest: Record<string, unknown> | null } | null }>(PR_DETAIL_QUERY, { owner, name, number })
    : graphql<{ repository: { issue: Record<string, unknown> | null } | null }>(ISSUE_DETAIL_QUERY, { owner, name, number }));

  const raw = (kind === "pr"
    ? (linksIn as { repository: { pullRequest: Record<string, unknown> | null } | null }).repository?.pullRequest
    : (linksIn as { repository: { issue: Record<string, unknown> | null } | null }).repository?.issue) as RawPR | undefined;
  if (!raw) throw new Error(`${repo}#${number} not found`);

  const item = toRef(raw, repo);
  const body = String((raw as unknown as { bodyText?: string }).bodyText ?? "");
  const closingRaw = ((raw as unknown as { closingIssuesReferences?: { nodes: RawRef[] } }).closingIssuesReferences?.nodes ?? []) as RawRef[];
  const closingRefs = closingRaw.map((node) => toRef(node, node.repository?.nameWithOwner ?? repo));

  const known = new Map<string, ItemRef>(closingRefs.map((ref) => [ref.id, ref]));
  const resolved = await resolveTargets(parseLinks(body, repo, number), known);
  for (const [id, ref] of resolved) known.set(id, ref);

  const [files, incoming] = await Promise.all([
    kind === "pr" ? fetchFiles(repo, number) : Promise.resolve(null),
    fetchIncoming(repo, number, item),
  ]);

  const commentsRaw = ((raw as unknown as { comments?: { totalCount: number; nodes: Parameters<typeof toComment>[0][] } }).comments ?? { totalCount: 0, nodes: [] });
  const threadsRaw = ((raw as unknown as { reviewThreads?: { nodes: Array<{ isResolved: boolean; isOutdated: boolean; comments: { nodes: Parameters<typeof toComment>[0][] } }> } }).reviewThreads?.nodes ?? []);
  const rollup = (raw as unknown as { statusCheckRollup?: { state: string; contexts: { nodes: Array<Record<string, unknown>> } } | null }).statusCheckRollup;

  return {
    item,
    body,
    comments: commentsRaw.nodes.map(toComment),
    commentCount: commentsRaw.totalCount,
    reviewThreads: threadsRaw.map((thread) => ({
      resolved: thread.isResolved,
      outdated: thread.isOutdated,
      comments: thread.comments.nodes.map(toComment),
    })),
    checks: rollup ? { state: rollup.state, contexts: checkContexts(rollup.contexts.nodes) } : null,
    files,
    diffStat:
      kind === "pr"
        ? {
            additions: Number((raw as unknown as { additions?: number }).additions ?? 0),
            deletions: Number((raw as unknown as { deletions?: number }).deletions ?? 0),
            changedFiles: Number((raw as unknown as { changedFiles?: number }).changedFiles ?? 0),
          }
        : null,
    links: linksOf(item, body, closingRefs, known),
    incoming,
  };
}

async function fetchFiles(repo: string, number: number): Promise<ChangedFile[]> {
  const raw = await cached(`files:${repo}#${number}`, () =>
    rest<Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }>>(
      `repos/${repo}/pulls/${number}/files?per_page=100`,
    ),
  );
  return raw.map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    patch: file.patch ?? "(no diff text: binary or too large)",
  }));
}

/** PRs whose body references this Item, so the one-hop graph has edges coming in too. */
async function fetchIncoming(repo: string, number: number, self: ItemRef): Promise<ItemRef[]> {
  try {
    const data = await cached(`inbound:${repo}#${number}`, () =>
      graphql<{ search: { nodes: Array<RawPR | null> } }>(INBOUND_QUERY, { q: `repo:${repo} is:pr "#${number}" in:body` }),
    );
    return data.search.nodes
      .filter((node): node is RawPR => Boolean(node))
      .map((node) => toRef(node, repo))
      .filter((ref) => ref.id !== self.id)
      .slice(0, 10);
  } catch {
    return [];
  }
}

/** Hover card data for any Item reference. Warm items cost nothing. */
export async function itemSummary(repo: string, number: number): Promise<ItemRef | null> {
  const cachedRef = recall(itemId(repo, number));
  if (cachedRef) return cachedRef;
  const [found] = await enrich([{ repo, number }]);
  return found ?? null;
}
