import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentEvent, AgentQuestion, AgentRunOptions, AgentRunner, Thread, ThreadState } from "../agent/index.ts";
import { EPOCH, fakeClock } from "../fake-clock.ts";
import { RateLimited, fetchItem } from "../github/index.ts";
import type { BranchUpdateResult, Commit, CopilotRequestResult, FullItem, GhRunner, Item, ItemDetail, ListedPR, RepoItems, Review } from "../github/index.ts";
import { fakeRex, rexPayload } from "../implement/fake-rex.ts";
import type { Implementation, RexRunner } from "../implement/index.ts";
import type { Poller, PollerStatus } from "../poller/index.ts";
import { openStore, type Store } from "../store/index.ts";
import { avatar } from "./avatar.ts";
import { ISSUE_CLOSED_ICON, ISSUE_ICON, MERGED_ICON, PR_CLOSED_ICON, PR_DRAFT_ICON, PR_ICON } from "./icons.ts";
import { createHandler } from "./server.ts";
import { STYLES, THEME_COLOR } from "./styles.ts";

let store: Store | undefined;
/** Every run's working directory: a real temp directory the registry created. */
const agentCwds: string[] = [];
afterEach(() => {
  store?.close();
  store = undefined;
  for (const cwd of agentCwds.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

const pr = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

const listing = (repo: string, openPRs: ListedPR[], extra: Partial<RepoItems> = {}): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs,
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
  ...extra,
});

interface FakePoller extends Poller {
  refreshed: string[];
  /** Every RateLimited the app handed the poller, in order. */
  backedOff: RateLimited[];
}

/** A poller that never reaches GitHub; `errors` is what `status()` reports per repository. */
const fakePoller = (
  repos: string[],
  options: {
    errors?: Record<string, string>;
    onRefresh?: (repo: string) => void;
    onRefreshItem?: (repo: string, kind: string, number: number, force: boolean) => void;
    /** The Item read GitHub never answers: `refreshItem` answers `false`, as a failed read does. */
    itemRefreshFails?: boolean;
    /** The Item read that blows up: `refreshItem` throws, as a poller's read can. */
    itemRefreshThrows?: boolean;
  } = {},
): FakePoller => {
  const refreshed: string[] = [];
  const backedOff: RateLimited[] = [];
  const status = (): PollerStatus => ({
    repos: repos.map((repo) => ({ repo, lastSuccessAt: null, lastError: options.errors?.[repo] ?? null })),
    backedOffUntil: null,
  });
  return {
    refreshed,
    backedOff,
    start: () => {},
    stop: () => {},
    backOff: (error) => backedOff.push(error),
    refreshRepo: async (repo) => {
      refreshed.push(repo);
      options.onRefresh?.(repo);
    },
    refreshItem: async (repo, kind, number, refresh) => {
      options.onRefreshItem?.(repo, kind, number, refresh?.force === true);
      if (options.itemRefreshThrows === true) throw new Error("poller boom");
      return options.itemRefreshFails !== true;
    },
    status,
  };
};

const app = (
  options: {
    review?: boolean;
    poller?: FakePoller;
    assets?: Map<string, string>;
    copilotReview?: (repo: string, number: number) => Promise<CopilotRequestResult>;
    updateBranch?: (repo: string, number: number) => Promise<BranchUpdateResult>;
    agentRunner?: AgentRunner;
    /** Where a repository's Implementation would open; null offers no verb, as a missing directory does. */
    implementation?: (repo: string) => Implementation | null;
    rexRunner?: RexRunner;
    /** A store to share with an earlier server, as a restart does. */
    store?: Store;
  } = {},
) => {
  const clock = fakeClock();
  store = options.store ?? openStore(":memory:", clock);
  const handler = createHandler({
    store,
    clock,
    // The route's wait is the clock's too: a test decides what each read sees, and never waits.
    sleep: async (ms) => clock.advance(ms),
    poller: options.poller ?? fakePoller([]),
    assets: options.assets ?? new Map([["app.js", "// app"]]),
    review: options.review ?? false,
    login: "owner",
    copilotReview: options.copilotReview ?? (async () => ({ status: "requested" })),
    updateBranch: options.updateBranch ?? (async () => ({ status: "updated" })),
    agentRunner: options.agentRunner ?? fakeAgent([]),
    implementation: options.implementation ?? (() => null),
    rexRunner: options.rexRunner ?? fakeRex({}).runner,
  });
  return { store, handler, clock };
};

const get = (handler: ReturnType<typeof app>["handler"], path: string) => handler(new Request(`http://local${path}`));

/** The marker a page's own GitHub link carries: the chord's handle, the tooltip and the key hint. */
const MARKED = `data-gh-link title="Copy GitHub link (⌘⇧Y)" aria-keyshortcuts="Meta+Shift+Y Control+Shift+Y"`;

/** The streamed sections a page sent, as the browser runs them: name and payload. */
const sections = (html: string): Array<{ name: string; payload: { id?: string; html?: string; message?: string } }> =>
  [...html.matchAll(/<script>__section\("(\w+)",([\s\S]*?)\)<\/script>/g)].map((match) => ({
    name: match[1]!,
    payload: JSON.parse(match[2]!) as { id?: string; html?: string; message?: string },
  }));

/** The page as the browser ends up with it: the shell, then every section's markup in its place. */
const settled = (html: string): string => sections(html).reduce((page, section) => page + (section.payload.html ?? ""), html);

/** Reads a streamed page one chunk at a time, so a test sees each part when the browser saw it. */
const chunks = (response: Response) => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  return async (): Promise<string> => {
    const { value, done } = await reader.read();
    return done ? "" : decoder.decode(value);
  };
};

test("Home lists cached In-flight PRs under their repository and hides repositories with none", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.track("acme/quiet");
  store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" }), pr("acme/busy", 8, { inFlight: false, title: "Someone else's" })]));
  store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 1, { inFlight: false })]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain("Fix the thing");
  expect(html).not.toContain("Someone else&#39;s");
  expect(html).toContain(`<h2><a href="/repo/acme/busy">`);
  expect(html).not.toContain(`<h2><a href="/repo/acme/quiet">`);
});

test("Home names itself in a hidden h1 that says what the title says", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<h1 class="sr-only">In-flight PRs</h1>`);
  expect(html).toContain(`<title>In-flight PRs · Forge View</title>`);
});

test("the review overlay's send route refuses a POST from another page", async () => {
  const { handler } = app({ review: true, assets: new Map([["feedback.js", "// overlay"]]) });
  const send = (headers: Record<string, string>) =>
    handler(new Request(`${HERE}/api/feedback/send`, { method: "POST", headers }));

  const foreign = await send({ origin: "https://elsewhere.example" });
  const own = await send({ origin: HERE });

  expect(foreign.status).toBe(403);
  expect(own.status).not.toBe(403);
});

test("a client bundle carries an ETag, and a matching If-None-Match gets a 304 without the code", async () => {
  const { handler } = app({ assets: new Map([["app.js", "// app"]]) });

  const first = await get(handler, "/assets/app.js");
  const etag = first.headers.get("etag") ?? "";
  const again = await handler(new Request("http://local/assets/app.js", { headers: { "if-none-match": etag } }));

  expect(first.status).toBe(200);
  expect(etag).not.toBe("");
  expect(again.status).toBe(304);
  expect(await again.text()).toBe("");
});

test("the boot id is one per server, so a restarted server hands every tab a new one", async () => {
  const before = app();
  const after = app();
  const bootId = async (handler: ReturnType<typeof app>["handler"]): Promise<unknown> =>
    (await (await get(handler, "/api/boot")).json()).bootId;

  const first = await bootId(before.handler);
  expect(typeof first).toBe("string");
  expect(await bootId(before.handler)).toBe(first);
  expect(await bootId(after.handler)).not.toBe(first);
});

test("a page preloads the Geist faces its first screen draws text in, and each one is served", async () => {
  const { handler } = app();

  const head = (await (await get(handler, "/")).text()).split("</head>")[0] ?? "";
  const preloaded = [...head.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map(
    (match) => match[1] ?? "",
  );

  expect(preloaded).toEqual(["/fonts/Geist-Regular.woff2", "/fonts/Geist-Medium.woff2", "/fonts/Geist-SemiBold.woff2"]);
  for (const href of preloaded) expect((await get(handler, href)).status).toBe(200);
});

test("review routes 404 without review mode", async () => {
  const { handler } = app();

  const home = await (await get(handler, "/")).text();
  const send = await handler(new Request("http://local/api/feedback/send", { method: "POST", body: "{}" }));
  const overlay = await get(handler, "/assets/feedback.js");

  expect(home).not.toContain("feedback.js");
  expect(send.status).toBe(404);
  expect(overlay.status).toBe(404);
});

test("review mode mounts the overlay script and the send route", async () => {
  const { handler } = app({ review: true, assets: new Map([["app.js", "// app"], ["feedback.js", "// overlay"]]) });

  const home = await (await get(handler, "/")).text();
  const send = await handler(new Request("http://local/api/feedback/send", { method: "POST", body: "{}" }));
  const overlay = await get(handler, "/assets/feedback.js");

  expect(home).toContain(`<script type="module" src="/assets/feedback.js"></script>`);
  expect(send.status).not.toBe(404);
  expect(overlay.status).toBe(200);
});

test("a repository with no cached listing shows a skeleton, then its section once the poller has fetched it", async () => {
  const poller = fakePoller(["acme/fresh"], {
    onRefresh: () => store?.putRepo("acme/fresh", listing("acme/fresh", [pr("acme/fresh", 3, { title: "Brand new" })])),
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/fresh");

  const html = await (await get(handler, "/")).text();

  expect(poller.refreshed).toEqual(["acme/fresh"]);
  expect(html).toContain(`<section class="repo-group" data-repo="acme/fresh"><div class="skel head">`);
  expect(html).toContain("__section(\"repo\"");
  expect(html).toContain("Brand new");
});

test("a poller error for a repository shows inline under its section", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/busy"], { errors: { "acme/busy": "HTTP 502" } }) });
  s.track("acme/busy");
  s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<p class="repo-error">could not refresh: HTTP 502</p>`);
});

test("the hover card's data comes from the cache, and an unknown Item is a 404", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));

  const hit = await get(handler, "/api/item/acme/busy/7");
  const miss = await get(handler, "/api/item/acme/busy/99");

  expect(await hit.json()).toMatchObject({ repo: "acme/busy", number: 7, title: "Fix the thing", kind: "pr" });
  expect(miss.status).toBe(404);
});

test("the hover card finds an Item cached only as detail, whichever kind and repository case", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  const issue = { ...pr("Acme/Busy", 31, { title: "Only fetched in full" }), kind: "issue" as const, bodyHTML: "<p>Body of 31</p>" };
  s.putItem("acme/busy", 31, { item: issue, headRefName: null, baseRefName: null, viewerDidAuthor: false, isCrossRepository: false, copilot: null, reviewDecision: null, merge: null, comments: [], reviewThreads: [], reviews: [], checks: [], files: [], commits: [] });

  const res = await get(handler, "/api/item/ACME/busy/31");

  expect(await res.json()).toMatchObject({ repo: "Acme/Busy", number: 31, kind: "issue", title: "Only fetched in full" });
});

/** An issue as a repository listing holds it: an Item with none of a PR's extra fields. */
const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  repo,
  number,
  kind: "issue",
  title: `Issue ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/issues/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  ...extra,
});

/** The same issue, as its own page carries it: plus GitHub's HTML for the body. */
const fullIssue = (repo: string, number: number, extra: Partial<Item> = {}): FullItem => ({
  ...issue(repo, number, extra),
  bodyHTML: `<p>Body of ${number}</p>`,
});

test("the Repo page shows the repository as the GitHub link, both tabs with counts, and one row per Item", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", {
    ...listing("acme/app", [pr("acme/app", 7, { title: "Fix the thing", author: "alice" })]),
    openIssues: [issue("acme/app", 12, { title: "Something broken", author: "bob" })],
  });

  const html = await (await get(handler, "/repo/acme/app")).text();
  const rows = html.split(`<div class="pr-row">`).slice(1);

  expect(html).toContain(`<a class="repo-name" href="https://github.com/acme/app" target="_blank" rel="noreferrer" ${MARKED}>acme/app</a>`);
  expect(html).toMatch(/Pull requests\s*<span class="count">\(1\)<\/span>/);
  expect(html).toMatch(/Issues\s*<span class="count">\(1\)<\/span>/);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain(`#7`);
  expect(rows[0]).toContain("Fix the thing");
  expect(rows[0]).toContain("alice");
  expect(rows[0]).toContain(`>7mo ago</time>`); // 2026-05-01 against the test clock's 2026-12-01
  expect(rows[1]).toContain(`#12`);
  expect(rows[1]).toContain("Something broken");
  expect(rows[1]).toContain("bob");
  expect(rows[1]).not.toContain("pr-flag"); // no checks, draft or review on an issue
  expect(html).toContain(`href="/item/acme/app/7"`);
});

test("a Repo row shows its author's GitHub avatar, with the login on hover", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { author: "alice" })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`<img class="avatar" src="https://github.com/alice.png?size=40" alt="alice" title="alice" loading="lazy" width="20" height="20">`);
});

test("an avatar's src percent-encodes the login, so no slash or query escapes the path", () => {
  expect(String(avatar("a/b"))).toContain(`src="https://github.com/a%2Fb.png?size=40"`);
  expect(String(avatar("a?x=1#y"))).toContain(`src="https://github.com/a%3Fx%3D1%23y.png?size=40"`);
  expect(String(avatar("a?x=1#y"))).toContain(`alt="a?x=1#y" title="a?x=1#y"`);
});

test("a Repo row whose author is null keeps the ghost text and shows no image", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { author: null })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain("ghost");
  expect(row).not.toContain("<img");
});

test("a draft PR row on the Repo page shows GitHub's draft octicon in the state slot and no Draft flag", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { isDraft: true })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`<span class="pr-icon state-draft">${PR_DRAFT_ICON}</span>`);
  expect(row).not.toContain(String(PR_ICON));
  expect(row).not.toContain(`aria-label="Draft"`);
});

test("a PR row on the Repo page carries the same review and checks flags as Home's rows", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { reviewDecision: "APPROVED", checks: "PENDING" })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`aria-label="Review: approved"`);
  expect(row).toContain(`aria-label="Checks: running"`);
});

test("a repository with no cached listing streams its tabs and lists in once the poller has fetched it", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefresh: () => store?.putRepo("acme/app", listing("acme/app", [pr("acme/app", 3, { title: "Brand new" })])),
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(poller.refreshed).toEqual(["acme/app"]);
  expect(html).toContain(`<div id="repo-page" data-repo="acme/app"><div class="item-sticky"><div class="skel head">`);
  expect(html).toContain(`__section("repo",{"repo":"acme/app"`);
  expect(html).toContain("Brand new");
  expect(html).toContain(`data-tab="prs"`); // the tabs arrive with the lists they count
  expect(html).toContain(`data-pane="issues"`);
});

test("a repository outside the Allowlist says so and is never fetched", async () => {
  const asked: string[] = [];
  const { handler } = app({ poller: fakePoller([], { onRefresh: (repo) => asked.push(repo) }) });

  const html = await (await get(handler, "/repo/other/thing")).text();

  expect(html).toContain("other/thing");
  expect(html).toContain("Not a tracked repository");
  expect(html).toContain(`href="https://github.com/other/thing"`);
  expect(html).toContain(`class="sidebar"`);
  expect(asked).toEqual([]);
});

test("an empty list on the Repo page is a muted line under a zero count", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", []));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(html).toMatch(/Pull requests\s*<span class="count">\(0\)<\/span>/);
  expect(html).toMatch(/Issues\s*<span class="count">\(0\)<\/span>/);
  expect(html).toContain(`<p class="muted">No open pull requests.</p>`);
  expect(html).toContain(`<p class="muted">No open issues.</p>`);
});

test("each Repo pane offers Open and Closed, the switch counting its own list while the tab keeps the open count", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7), pr("acme/app", 8)], {
    openIssues: [issue("acme/app", 12)],
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED" }), issue("acme/app", 10, { state: "CLOSED" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(html).toContain(`<a class="tab" data-tab="prs" href="#prs">Pull requests <span class="count">(2)</span></a>`);
  expect(html).toContain(`<a class="tab" data-tab="issues" href="#issues">Issues <span class="count">(1)</span></a>`);
  expect(html).toContain(`<a class="switch" data-list="open" href="#prs"><span class="count">2</span> Open</a>`);
  expect(html).toContain(`<a class="switch" data-list="closed" href="#prs-closed"><span class="count">1</span> Closed</a>`);
  expect(html).toContain(`<a class="switch" data-list="open" href="#issues"><span class="count">1</span> Open</a>`);
  expect(html).toContain(`<a class="switch" data-list="closed" href="#issues-closed"><span class="count">2</span> Closed</a>`);
});

test("the closed lists show merged PRs and closed issues with their state octicons and none of Home's flags", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [], {
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED", title: "Merged thing" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED", title: "Closed thing" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const body = html.slice(html.indexOf(`<div id="repo-page"`));
  const prs = body.slice(body.indexOf(`data-pane="prs"`), body.indexOf(`data-pane="issues"`));
  const merged = prs.slice(prs.indexOf(`<div class="repo-list" data-list="closed">`));
  const closed = body.slice(body.indexOf(`data-pane="issues"`)).split(`<div class="repo-list" data-list="closed">`)[1] ?? "";

  expect(merged).toContain(`<span class="pr-icon state-merged">${MERGED_ICON}</span>`);
  expect(merged).toContain(`<a class="pr-title item-ref" href="/item/acme/app/3"`);
  expect(merged).not.toContain(`class="pr-flags"`);
  expect(closed).toContain(`<span class="pr-icon state-closed">${ISSUE_CLOSED_ICON}</span>`);
  expect(closed).toContain(`<a class="pr-title item-ref" href="/item/acme/app/9"`);
  expect(closed).not.toContain(`class="pr-flags"`);
  expect(merged).toContain(`<p class="muted">Merged or closed in the last 30 days.</p>`);
  expect(closed).toContain(`<p class="muted">Merged or closed in the last 30 days.</p>`);
});

test("a closed-unmerged PR carries the closed PR octicon while a merged one keeps the merge icon", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [], {
    closedPRsLast30Days: [
      pr("acme/app", 4, { state: "CLOSED", closedAt: "2026-05-02T09:00:00Z", title: "Abandoned thing" }),
      pr("acme/app", 3, { state: "MERGED", title: "Merged thing" }),
    ],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const body = html.slice(html.indexOf(`<div id="repo-page"`));
  const closed = body.slice(body.indexOf(`data-pane="prs"`), body.indexOf(`data-pane="issues"`));

  expect(closed).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
  expect(closed).toContain(`<a class="pr-title item-ref" href="/item/acme/app/4"`);
  expect(closed).toContain(`<span class="pr-icon state-merged">${MERGED_ICON}</span>`);
  expect(closed).toContain(`<a class="pr-title item-ref" href="/item/acme/app/3"`);
});

test("a draft closed without merging shows the closed PR octicon, while an open draft keeps the draft one", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 8, { isDraft: true })], {
    closedPRsLast30Days: [pr("acme/app", 4, { state: "CLOSED", isDraft: true, closedAt: "2026-05-02T09:00:00Z" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const body = html.slice(html.indexOf(`<div id="repo-page"`));
  const prs = body.slice(body.indexOf(`data-pane="prs"`), body.indexOf(`data-pane="issues"`));
  const open = prs.slice(prs.indexOf(`<div class="repo-list" data-list="open">`), prs.indexOf(`<div class="repo-list" data-list="closed">`));
  const closed = prs.slice(prs.indexOf(`<div class="repo-list" data-list="closed">`));

  expect(closed).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
  expect(closed).not.toContain(`state-draft`);
  expect(open).toContain(`<span class="pr-icon state-draft">${PR_DRAFT_ICON}</span>`);
});

test("an empty closed list says nothing was merged or closed in the last 30 days", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(html).toContain(`<p class="muted">No pull requests merged or closed in the last 30 days.</p>`);
  expect(html).toContain(`<p class="muted">No issues closed in the last 30 days.</p>`);
});

test("a row's number links to the Item on GitHub, so the browser's own menu can copy the link", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)], {
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED" })],
  }));

  const home = await (await get(handler, "/")).text();
  const repo = await (await get(handler, "/repo/acme/app")).text();

  expect(home).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/7" target="_blank" rel="noreferrer">#7</a>`);
  expect(repo).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/7" target="_blank" rel="noreferrer">#7</a>`);
  expect(repo).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/3" target="_blank" rel="noreferrer">#3</a>`);
  expect(repo).toContain(`<a class="pr-num" href="https://github.com/acme/app/issues/9" target="_blank" rel="noreferrer">#9</a>`);
});

test("a poller error for the repository shows inline on its Repo page", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"], { errors: { "acme/app": "HTTP 502" } }) });
  s.track("acme/app");
  s.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(html).toContain(`<p class="repo-error">could not refresh: HTTP 502</p>`);
  expect(html).toContain("PR 7"); // the cached rows still show
});

test("a malformed percent-encoding in the path is a plain 404, not a 500", async () => {
  const { handler } = app();
  const logged = spyOn(console, "error").mockImplementation(() => {});

  const res = await get(handler, "/%E0%A4%A");

  expect(res.status).toBe(404);
  expect(logged).not.toHaveBeenCalled();
  logged.mockRestore();
});

test("page and asset routes answer GET and HEAD only; the send route answers POST only", async () => {
  const { handler } = app({ review: true, assets: new Map([["feedback.js", "// overlay"]]) });
  const call = (method: string, path: string) => handler(new Request(`http://local${path}`, { method }));

  const home = await call("POST", "/");
  const asset = await call("DELETE", "/assets/feedback.js");
  const send = await call("GET", "/api/feedback/send");

  expect([home.status, asset.status, send.status]).toEqual([405, 405, 405]);
  expect(home.headers.get("allow")).toBe("GET, HEAD");
  expect(asset.headers.get("allow")).toBe("GET, HEAD");
  expect(send.headers.get("allow")).toBe("POST");
  expect((await call("HEAD", "/")).status).toBe(200);
});

test("a Home row shows review-decision and checks icons from the PR's fields", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [
    pr("acme/app", 1, { reviewDecision: "CHANGES_REQUESTED", checks: "FAILURE" }),
    pr("acme/app", 2),
  ]));

  const html = await (await get(handler, "/")).text();
  const rows = html.split(`<span class="pr-flags">`);

  expect(rows).toHaveLength(3); // every row has a flags group
  const slots = (row: string) => row.split("</span></span>")[0]!.match(/<span class="pr-flag[ "]/g)!.length;
  expect([slots(rows[1]!), slots(rows[2]!)]).toEqual([2, 2]); // fixed slots keep the columns aligned
  const flagged = rows[1]!.split("</span></span>")[0]!;
  expect(flagged).toContain(`aria-label="Review: changes requested"`);
  expect(flagged).toContain(`aria-label="Checks: failing"`);
  expect(flagged).not.toContain(`aria-label="Draft"`);
});

test("the approved and changes-requested flags are filled octicons, not stroked rings", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [
    pr("acme/app", 1, { reviewDecision: "APPROVED" }),
    pr("acme/app", 2, { reviewDecision: "CHANGES_REQUESTED" }),
  ]));

  const html = await (await get(handler, "/")).text();
  const icon = (label: string) => html.split(`aria-label="${label}"`)[1]?.split("</span>")[0] ?? "";

  for (const label of ["Review: approved", "Review: changes requested"]) {
    expect(icon(label)).toContain(`viewBox="0 0 16 16"`);
    expect(icon(label)).toContain(`fill="currentColor"`);
    expect(icon(label)).not.toContain("stroke=");
  }
});

test("a non-draft PR with no review decision asks for review, and a draft with none asks for nothing", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [
    pr("acme/app", 1, { reviewDecision: null }),
    pr("acme/app", 2, { isDraft: true, reviewDecision: null }),
  ]));

  const html = await (await get(handler, "/")).text();
  const slots = (row: string) => row.split("</span></span>")[0]!;
  const rows = html.split(`<span class="pr-flags">`);

  expect(slots(rows[1]!)).toContain(`aria-label="Review: needed"`);
  expect(slots(rows[2]!)).not.toContain("aria-label");
});

test("a draft PR row on Home shows GitHub's draft octicon and no Draft flag", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 1, { isDraft: true })]));

  const row = (await (await get(handler, "/")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`<span class="pr-icon state-draft">${PR_DRAFT_ICON}</span>`);
  expect(row).not.toContain(String(PR_ICON));
  expect(row).not.toContain(`aria-label="Draft"`);
});

/** An Item as its own page carries it: a listing's fields, plus GitHub's HTML for the body. */
const fullItem = (repo: string, number: number, extra: Partial<ListedPR> & { bodyHTML?: string } = {}): FullItem => {
  const item = pr(repo, number, extra);
  return { ...item, bodyHTML: `<p>${item.body}</p>`, ...extra };
};

const detail = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item: fullItem(repo, number, { title: "Add the widget", body: "Widget **body**", author: "alice" }),
  headRefName: "widget",
  baseRefName: "main",
  viewerDidAuthor: true,
  isCrossRepository: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
  ...extra,
});

test("a tracked, cached PR shows header, tabs and body, with the checks popover listing the failing job first", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    checks: [
      { name: "lint", status: "COMPLETED", conclusion: "SUCCESS", url: null },
      { name: "unit (a)", status: "COMPLETED", conclusion: "SUCCESS", url: null },
      { name: "unit (b)", status: "COMPLETED", conclusion: "FAILURE", url: null },
    ],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain("Add the widget");
  expect(html).toContain(`badge state-open`);
  expect(html).toContain("acme/app#5");
  expect(html).toContain("alice");
  expect(html).toContain(`<a class="gh-ref" href="https://github.com/acme/app/pull/5" target="_blank" rel="noreferrer" ${MARKED}>acme/app#5</a>`);
  expect(html).not.toContain("open on GitHub");
  expect(html.match(/class="tab" data-tab="(\w+)"/g)).toEqual([
    `class="tab" data-tab="overview"`, `class="tab" data-tab="history"`, `class="tab" data-tab="diff"`,
  ]);
  expect(html).toContain(`<div id="graph-slot"><p class="muted">No linked Items</p></div>`);
  expect(html).toContain(`<div class="md"><p>Widget **body**</p></div>`);
  expect(html).not.toContain("Not built yet");
  expect(html.indexOf("unit")).toBeLessThan(html.indexOf("lint")); // the failing job leads
  expect(html).toContain("1 failing of 2 checks");
});

test("the Item header and each comment show the author's avatar inside the profile link", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "hi", bodyHTML: "<p>hi</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<a class="user-ref" href="https://github.com/alice" target="_blank" rel="noreferrer"><img class="avatar" src="https://github.com/alice.png?size=40" alt="alice" title="alice"`);
  expect(html).toContain(`<img class="avatar" src="https://github.com/bob.png?size=40" alt="bob" title="bob"`);
});

test("an Item and a comment with no author show ghost text and no avatar", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const base = detail("acme/app", 5);
  store.putItem("acme/app", 5, {
    ...base,
    item: { ...base.item, author: null },
    comments: [{ author: null, body: "hi", bodyHTML: "<p>hi</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null }],
  });

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html.match(/ghost/g)).toHaveLength(2); // the header and the comment
  expect(html).not.toContain(`class="avatar"`);
});

test("a PR's Diff pane shows counts, one block per file, escaped patches and a muted line for a null patch", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    files: [
      { path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1,2 +1,3 @@\n keep\n-old\n+<script>alert(1)</script>\n+more" },
      { path: "logo.png", additions: 0, deletions: 0, patch: null },
    ],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain("Changed files · 2 files");
  expect(html).toContain(`<span class="add-count">+2</span> <span class="del-count">−1</span></h2>`);
  expect(html).toContain(`<span class="name">src/a.ts</span>`);
  expect(html).toContain(`<span class="name">logo.png</span>`);
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toContain("<script>alert(1)");
  expect(html).toContain(`<p class="muted">No diff shown</p>`);
  expect(html).toContain(`data-diff-view="split"`);
});

test("an issue has no Diff tab and no checks", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const issue = detail("acme/app", 6);
  store.putItem("acme/app", 6, { ...issue, item: { ...issue.item, kind: "issue" } });

  const html = await (await get(handler, "/item/acme/app/6")).text();

  expect(html).not.toContain(`class="tab" data-tab="diff"`);
  expect(html).not.toContain("panel-diff");
  expect(html).not.toContain("panel-checks");
  expect(html.slice(html.indexOf("<main"))).not.toContain("checks-pop");
});

const checkRun = (name: string, conclusion: string | null, status = "COMPLETED") => ({ name, status, conclusion, url: null });
const headerOf = async (checks: ReturnType<typeof checkRun>[]): Promise<string> => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 8, detail("acme/app", 8, { checks }));
  const html = await (await get(handler, "/item/acme/app/8")).text();
  return html.slice(html.indexOf(`id="item-meta"`), html.indexOf(`class="tabs"`));
};

test("the header's checks summary counts passing, failing and pending checks, or says there are none", async () => {
  const passing = await headerOf([checkRun("a", "SUCCESS"), checkRun("b", "SUCCESS")]);
  expect(passing).toContain("2/2 checks passing");
  expect(passing).toContain(`class="checks-pop success"`);

  const failing = await headerOf([checkRun("a", "SUCCESS"), checkRun("b", "FAILURE"), checkRun("c", null, "IN_PROGRESS")]);
  expect(failing).toContain("1/3 checks failing");
  expect(failing).toContain(`class="checks-pop failing"`);

  const pending = await headerOf([checkRun("a", "SUCCESS"), checkRun("c", null, "IN_PROGRESS")]);
  expect(pending).toContain("1/2 checks pending");
  expect(pending).toContain(`class="checks-pop pending"`);

  const none = await headerOf([]);
  expect(none).toContain("no checks");
  expect(none).not.toContain("checks-pop");
});

test("the checks popover lists the failing job before the passing one", async () => {
  const head = await headerOf([checkRun("lint", "SUCCESS"), checkRun("unit", "FAILURE")]);
  expect(head.indexOf("unit")).toBeGreaterThan(-1);
  expect(head.indexOf("unit")).toBeLessThan(head.indexOf("lint"));
});

/** An Item page's header, split where its rows are: the identity row, then the PR health row. */
const rowsOf = (html: string): { identity: string; health: string } => ({
  identity: html.slice(html.indexOf(`id="item-meta"`), html.indexOf(`id="item-health"`)),
  health: html.slice(html.indexOf(`id="item-health"`), html.indexOf(`class="tabs"`)),
});

test("the Item header keeps identity on its own row and PR health on the next", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    reviewDecision: "APPROVED",
    checks: [checkRun("lint", "SUCCESS")],
    merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false },
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const { identity, health } = rowsOf(html);

  expect(identity).toContain(`<span class="badge state-open" role="img" title="Open pull request" aria-label="Open pull request">${PR_ICON}open</span>`);
  expect(identity).toContain(`<a class="gh-ref" href="https://github.com/acme/app/pull/5" target="_blank" rel="noreferrer" ${MARKED}>acme/app#5</a>`);
  expect(identity).toContain("alice");
  expect(identity).toContain(`updated <time datetime="2026-05-01T09:00:00Z">May 1, 2026</time>`);
  expect(identity).not.toContain("checks-pop");
  expect(identity).not.toContain("pr-copilot");
  expect(identity).not.toContain("Checks");

  expect(health).toContain(`1/1 checks passing`);
  expect(health).toContain("pr-copilot");
  expect(health).toContain("Conflicts with base");
  // The review decision leads the row, then the checks, then Copilot, then the merge note.
  expect(health.indexOf(`class="pr-flag ok"`)).toBeLessThan(health.indexOf("checks-pop"));
  expect(health.indexOf("checks-pop")).toBeLessThan(health.indexOf("pr-copilot"));
  expect(health.indexOf("pr-copilot")).toBeLessThan(health.indexOf("Conflicts with base"));
});

test("an issue's header has no PR health row", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const issue = detail("acme/app", 6);
  store.putItem("acme/app", 6, { ...issue, item: { ...issue.item, kind: "issue" } });

  const html = await (await get(handler, "/item/acme/app/6")).text();

  expect(html).toContain(`id="item-meta"`);
  expect(html).not.toContain(`id="item-health"`);
});

/** An Item page's HTML, for an Item that differs from a plain open PR as `extra` says. */
const itemPageOf = async (extra: Partial<Item>): Promise<string> => {
  const { store, handler } = app();
  store.track("acme/app");
  const page = detail("acme/app", 5);
  store.putItem("acme/app", 5, { ...page, item: { ...page.item, ...extra } });
  return await (await get(handler, "/item/acme/app/5")).text();
};

/** The badge of an Item that differs from a plain open PR as `extra` says. */
const badgeOf = async (extra: Partial<Item>): Promise<string> => rowsOf(await itemPageOf(extra)).identity;

test("the head's badge says whether the Item is an issue or a PR, and which state that kind is in", async () => {
  expect(await badgeOf({ kind: "issue", state: "OPEN" })).toContain(`<span class="badge state-open" role="img" title="Open issue" aria-label="Open issue">${ISSUE_ICON}open</span>`);
  expect(await badgeOf({ kind: "issue", state: "CLOSED" })).toContain(`<span class="badge state-closed" role="img" title="Closed issue" aria-label="Closed issue">${ISSUE_CLOSED_ICON}closed</span>`);
  expect(await badgeOf({ state: "OPEN" })).toContain(`<span class="badge state-open" role="img" title="Open pull request" aria-label="Open pull request">${PR_ICON}open</span>`);
  expect(await badgeOf({ state: "OPEN", isDraft: true })).toContain(`<span class="badge state-draft" role="img" title="Draft pull request" aria-label="Draft pull request">${PR_DRAFT_ICON}draft</span>`);
  expect(await badgeOf({ state: "MERGED" })).toContain(`<span class="badge state-merged" role="img" title="Merged pull request" aria-label="Merged pull request">${MERGED_ICON}merged</span>`);
  expect(await badgeOf({ state: "CLOSED" })).toContain(`<span class="badge state-closed" role="img" title="Closed pull request" aria-label="Closed pull request">${PR_CLOSED_ICON}closed</span>`);
});

test("a PR closed while still a draft reads closed, not draft, in the head and the pinned line", async () => {
  const html = await itemPageOf({ state: "CLOSED", isDraft: true });
  const { identity } = rowsOf(html);
  const bar = html.slice(html.indexOf(`class="item-compact"`), html.indexOf(`class="tabs"`));

  expect(identity).toContain(`<span class="badge state-closed" role="img" title="Closed pull request" aria-label="Closed pull request">${PR_CLOSED_ICON}closed</span>`);
  expect(bar).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
});

test("the Agent button closes the title line and stays out of the identity row", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const html = await (await get(handler, "/item/acme/busy/7")).text();
  const title = html.slice(html.indexOf(`<h1 id="item-title">`), html.indexOf("</h1>"));
  const { identity } = rowsOf(html);

  expect(title).toContain(`<span class="item-title-text">PR 7</span>`);
  // The button that opens the Thread closes the row; the Agent's verbs are the panel's, not its.
  expect(title).toContain(`<button type="button" class="thread-agent-button" data-thread-toggle`);
  expect(title).not.toContain(`id="agent-menu"`);
  expect(title).not.toContain(`id="item-meta"`);
  expect(identity).not.toContain("thread-agent-button");
});

test("a title that wraps keeps the Agent button on the right of its first line", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const html = await (await get(handler, "/item/acme/busy/7")).text();
  const title = html.slice(html.indexOf(`<h1 id="item-title">`), html.indexOf("</h1>"));
  /** One rule's declarations, as the stylesheet writes them. */
  const rule = (selector: string): string => {
    const start = STYLES.indexOf(`${selector} {`);
    return STYLES.slice(start, STYLES.indexOf("}", start));
  };

  // The text comes first and takes the remaining width, so the menu keeps the right end.
  expect(title.indexOf(`<span class="item-title-text">`)).toBeLessThan(title.indexOf(`class="item-agents"`));
  expect(rule("#item-title .item-title-text")).toContain("flex: 1");
  expect(rule("#item-title .item-title-text")).toContain("min-width: 0");
  // The menu keeps its width, and the line never wraps it onto a row of its own.
  expect(rule(".item-agents")).toContain("flex: none");
  expect(rule("#item-title")).not.toContain("flex-wrap");
});

test("the pinned line keeps the PR's state icon, number and one-line title", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { item: fullItem("acme/app", 5, { title: "Add <script>alert(1)</script> the widget" }) }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const bar = html.slice(html.indexOf(`class="item-compact"`), html.indexOf(`class="tabs"`));

  expect(bar).toContain(`<span class="pr-icon state-open">${PR_ICON}</span>`);
  expect(bar).toContain(`<span class="pr-num">#5</span>`);
  expect(bar).toContain(`<span class="pr-title">Add &lt;script&gt;alert(1)&lt;/script&gt; the widget</span>`);
  expect(bar).not.toContain("<script>");
  expect(html.indexOf(`class="item-compact"`)).toBeLessThan(html.indexOf(`class="tabs"`));
});

test("the pinned line's icon tells a merged or closed PR from an open one", async () => {
  const barOf = async (extra: Partial<Item>): Promise<string> => {
    const html = await itemPageOf(extra);
    return html.slice(html.indexOf(`class="item-compact"`), html.indexOf(`class="tabs"`));
  };

  expect(await barOf({ state: "MERGED" })).toContain(`<span class="pr-icon state-merged">${MERGED_ICON}</span>`);
  expect(await barOf({ state: "CLOSED" })).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
});

test("the pinned line keeps its distance from the viewport top, and its arrival moves nothing", () => {
  /** One rule's declarations, as the stylesheet writes them. */
  const rule = (selector: string): string => {
    const start = STYLES.indexOf(`${selector} {`);
    return STYLES.slice(start, STYLES.indexOf("}", start));
  };

  // The bar pins one line's height below the top, and the line is drawn in that strip, out of
  // flow: it adds no height, so it cannot push the tabs or the body down.
  expect(rule(".item-sticky.item-bar")).toContain("--item-compact: calc(var(--space-4) + 32px)");
  expect(rule(".item-sticky.item-bar")).toContain("top: var(--item-compact)");
  expect(rule(".item-compact")).toContain("position: absolute");
  expect(rule(".item-compact")).toContain("bottom: 100%");
  expect(rule(".item-compact")).toContain("padding: var(--space-4) var(--space-6) 0");
  // The gap above the tabs is the bar's padding, so no margin escapes the bar's painted box.
  expect(rule(".item-sticky.item-bar")).toContain("padding-top: var(--space-3)");
  expect(rule(".item-sticky.item-bar .tabs")).toContain("margin-top: 0");
  // Nothing grows the bar for the line; only its own visibility changes.
  expect(STYLES).not.toContain("html[data-compact] .item-sticky");
  expect(rule("html[data-compact] .item-compact")).toContain("visibility: visible");
  expect(STYLES).toContain("@media (prefers-reduced-motion: reduce) { .item-compact, html[data-compact] .item-compact { transition: none; } }");
});

test("the review chip names the reviewers whose verdict GitHub's decision reports", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const review = (author: string, state: Review["state"], submittedAt: string): Review => ({
    author, state, submittedAt, body: "", bodyHTML: "", url: `https://x/${author}`,
  });
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    reviewDecision: "APPROVED",
    // bob changed his mind; dave only commented; the bot is no approval.
    reviews: [
      review("bob", "CHANGES_REQUESTED", "2026-05-01T10:00:00Z"),
      review("bob", "APPROVED", "2026-05-02T10:00:00Z"),
      review("dave", "COMMENTED", "2026-05-02T11:00:00Z"),
      review("carol", "APPROVED", "2026-05-02T12:00:00Z"),
    ],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<span class="pr-flag ok" title="Review: approved — bob, carol" role="img" aria-label="Review: approved — bob, carol">`);
});

test("a draft PR carries no review chip, as its Home row carries none", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    reviewDecision: "REVIEW_REQUIRED",
    item: fullItem("acme/app", 5, { isDraft: true }),
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(rowsOf(html).health).not.toContain("pr-flag");
});

test("the Overview carries the graph slot and the body, with no Body or CI checks headings", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 9, detail("acme/app", 9, { checks: [checkRun("lint", "SUCCESS")] }));
  const html = await (await get(handler, "/item/acme/app/9")).text();
  const overview = html.slice(html.indexOf(`<div class="tab-pane" data-pane="overview"`), html.indexOf(`<div class="tab-pane" data-pane="history"`));

  expect(overview).toContain(`id="graph-slot"`);
  expect(overview).toContain(`<div class="md"><p>Widget **body**</p></div>`);
  expect(overview).not.toContain("<h2>");
  expect(overview).not.toContain("check-row");
  expect(html).not.toContain("panel-body");
});

test("an Item never fetched shows a skeleton, then the page once the poller has stored it", async () => {
  const asked: string[] = [];
  const poller = fakePoller(["acme/app"], {
    onRefreshItem: (repo, kind, number) => {
      asked.push(`${repo}:${kind}:${number}`);
      if (kind === "issue") store?.putItem(repo, number, detail(repo, number));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const html = await (await get(handler, "/item/acme/app/9")).text();

  expect(asked).toEqual(["acme/app:pr:9", "acme/app:issue:9"]); // kind unknown: PR first, then issue
  expect(html).toContain(`<div class="skel">`);
  expect(html).toContain(`__section("item"`);
  expect(html).toContain("Add the widget");
});

test("an Item never fetched shows the header its summary already knows while the read runs", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"]) });
  s.track("acme/app");
  s.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { title: "Fix the thing", state: "OPEN" })]));

  const html = await (await get(handler, "/item/acme/app/7")).text();

  expect(html).toContain(`<h1 id="item-title">Fix the thing</h1>`);
  expect(html).toContain(`<span class="badge state-open" role="img" title="Open pull request" aria-label="Open pull request">${PR_ICON}open</span>`);
  expect(html).toContain(`href="https://github.com/acme/app/pull/7"`);
  expect(html).toContain(`acme/app#7`);
  expect(html).toContain(`<div class="skel"></div>`); // the rest of the page is still to come
});

test("an Item's page carries each body's GitHub HTML in its first HTML, with no section left to fill", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "a comment", bodyHTML: "<p>comment <em>html</em></p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null }],
  }));

  const next = chunks(await get(handler, "/item/acme/app/5"));
  const page = await next();

  expect(page).toContain("Add the widget");
  expect(page).toContain(`id="graph-slot"`);
  expect(page).toContain(`<div class="md"><p>Widget **body**</p></div>`);
  expect(page).toContain(`<div class="md"><p>comment <em>html</em></p></div>`);
  expect(page).not.toContain(`<pre class="body">`);
  expect(await next()).not.toContain(`__section("markdown"`);
});

test("a refreshed Item is sent again as one section, its bodies already in place", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefreshItem: (repo, kind, number) => {
      if (kind !== "pr") return;
      store?.putItem(repo, number, detail(repo, number, { item: fullItem(repo, number, { title: "Renamed since the click", body: "New **body**" }) }));
    },
  });
  const { store: s, handler, clock } = app({ poller });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));
  clock.advance(60_000); // the read that follows is newer than the copy in the store

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<div class="md"><p>Widget **body**</p></div>`); // the cached page, at once
  const sent = sections(html);
  expect(sent.map((section) => section.name)).toEqual(["item"]);
  expect(String(sent[0]!.payload.html)).toContain("Renamed since the click");
  expect(String(sent[0]!.payload.html)).toContain(`<div class="md"><p>New **body**</p></div>`);
  expect(String(sent[0]!.payload.html)).not.toContain(`<pre class="body">`);
});

test("a failed fetch is an error line inside the page, not a 500", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"], { errors: { "acme/app": "HTTP 502" } }) });
  s.track("acme/app");

  const res = await get(handler, "/item/acme/app/9");
  const html = await res.text();

  expect(res.status).toBe(200);
  expect(html).toContain(`__section("error",{"message":"HTTP 502"})`);
  expect(html).toContain(`class="sidebar"`);
});

test("an Item whose refresh throws sends its cached page first, then the error line", async () => {
  const rejections: unknown[] = [];
  const capture = (reason: unknown): number => rejections.push(reason);
  process.on("unhandledRejection", capture);
  try {
    const poller = fakePoller(["acme/app"], { itemRefreshThrows: true });
    const { store: s, handler } = app({ poller });
    s.track("acme/app");
    s.putItem("acme/app", 5, detail("acme/app", 5));

    const next = chunks(await get(handler, "/item/acme/app/5"));
    expect(await next()).toContain(`<div class="md"><p>Widget **body**</p></div>`);

    let rest = "";
    for (let chunk = await next(); chunk; chunk = await next()) rest += chunk;
    expect(rest).toContain(`__section("error",{"message":"poller boom"})`);
    expect(rejections).toEqual([]);
  } finally {
    process.off("unhandledRejection", capture);
  }
});

test("a client that cancels mid-page leaves the page's later sections as a no-op", async () => {
  const rejections: unknown[] = [];
  const capture = (reason: unknown): number => rejections.push(reason);
  process.on("unhandledRejection", capture);
  try {
    const poller = fakePoller(["acme/app"]);
    const read = poller.refreshItem;
    /** The GitHub read the tab is gone during. */
    let release = (): void => {};
    poller.refreshItem = async (repo, kind, number, refresh) => {
      await new Promise<void>((resolve) => (release = resolve));
      return read(repo, kind, number, refresh);
    };
    const { store: s, handler } = app({ poller });
    s.track("acme/app");
    s.putItem("acme/app", 5, detail("acme/app", 5));

    const response = await get(handler, "/item/acme/app/5");
    const reader = response.body!.getReader();
    await reader.read(); // the shell and the cached page
    await reader.cancel(); // the tab is gone while its body is still with GitHub

    for (const call of [release]) call();
    await settle();
    expect(rejections).toEqual([]);
  } finally {
    process.off("unhandledRejection", capture);
  }
});

test("an untracked repository shows the notice and the GitHub link and fetches nothing", async () => {
  const asked: string[] = [];
  const { handler } = app({ poller: fakePoller([], { onRefreshItem: (repo) => asked.push(repo) }) });

  const html = await (await get(handler, "/item/other/thing/3")).text();

  expect(html).toContain("other/thing#3");
  expect(html).toContain("Not a tracked repository");
  expect(html).toContain(`href="https://github.com/other/thing/issues/3"`);
  expect(asked).toEqual([]);
});

test("every page marks its GitHub link for the copy chord, with the title and the keys", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5));
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

  const item = await (await get(handler, "/item/acme/app/5")).text();
  expect(item).toContain(`<a class="gh-ref" href="https://github.com/acme/app/pull/5" target="_blank" rel="noreferrer" ${MARKED}>acme/app#5</a>`);

  const repo = await (await get(handler, "/repo/acme/app")).text();
  expect(repo).toContain(`<a class="repo-name" href="https://github.com/acme/app" target="_blank" rel="noreferrer" ${MARKED}>acme/app</a>`);

  const untrackedItem = await (await get(handler, "/item/other/thing/3")).text();
  expect(untrackedItem).toContain(`<a class="gh" href="https://github.com/other/thing/issues/3" target="_blank" rel="noreferrer" ${MARKED}>open on GitHub ↗</a>`);

  const untrackedRepo = await (await get(handler, "/repo/other/thing")).text();
  expect(untrackedRepo).toContain(`<a class="gh" href="https://github.com/other/thing" target="_blank" rel="noreferrer" ${MARKED}>open on GitHub ↗</a>`);
});

test("History interleaves comments, review threads and commits, newest first", async () => {
  const comment = (body: string, createdAt: string) => ({ author: "bob", body, bodyHTML: `<p>${body}</p>`, createdAt, url: "https://x/c", path: null, line: null });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [comment("middle-comment", "2026-05-02T10:00:00Z")],
    reviewThreads: [{ resolved: false, outdated: false, comments: [{ ...comment("newest-thread", "2026-05-03T10:00:00Z"), path: "a.ts", line: 4 }] }],
    commits: [{ oid: "abc1234def", abbreviatedOid: "abc1234", headline: "oldest-commit", author: "alice", committedDate: "2026-05-01T10:00:00Z", url: "https://x/commit" }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const order = ["newest-thread", "middle-comment", "oldest-commit"].map((text) => html.indexOf(text));

  expect(order.every((at) => at > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("History stamps are Intl dates in UTC, not sliced ISO", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  // 23:30 UTC keeps its own day in UTC; an ambient zone east of it would roll over to May 3.
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "late", bodyHTML: "<p>late</p>", createdAt: "2026-05-02T23:30:00Z", url: "https://x/c", path: null, line: null }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<time datetime="2026-05-02T23:30:00Z">May 2, 2026 at 23:30</time>`);
});

test("History shows a review body with its state at submittedAt and skips empty-body reviews", async () => {
  const review = (body: string, state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED", submittedAt: string) => ({ author: "copilot", body, bodyHTML: `<p>${body}</p>`, state, submittedAt, url: "https://x/review" });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "older-comment", bodyHTML: "<p>older-comment</p>", createdAt: "2026-05-01T10:00:00Z", url: "https://x/c", path: null, line: null }],
    reviews: [
      review("Pull request overview", "COMMENTED", "2026-05-02T10:00:00Z"),
      review("", "APPROVED", "2026-05-03T10:00:00Z"),
      review("please fix", "CHANGES_REQUESTED", "2026-05-04T10:00:00Z"),
    ],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const order = ["please fix", "Pull request overview", "older-comment"].map((text) => html.indexOf(text));

  expect(order.every((at) => at > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(html).toContain("changes requested");
  expect(html).not.toContain(">approved<");
  expect(html.match(/class="comment review"/g)?.length).toBe(2);
});

test("a review state outside the label map shows its own words, not 'undefined', and its class is escaped", async () => {
  const review = (body: string, state: string, submittedAt: string) =>
    ({ author: "copilot", body, bodyHTML: `<p>${body}</p>`, state: state as Review["state"], submittedAt, url: "https://x/review" });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    reviews: [
      review("dismissed-body", "DISMISSED", "2026-05-02T10:00:00Z"),
      review("unknown-body", "FUTURE_STATE", "2026-05-03T10:00:00Z"),
      review("quoted-body", `A"B`, "2026-05-04T10:00:00Z"),
    ],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<span class="review-state dismissed">dismissed</span>`);
  expect(html).toContain(`<span class="review-state future_state">future state</span>`);
  expect(html).toContain(`<span class="review-state a&quot;b">a&quot;b</span>`);
  expect(html).not.toContain("undefined");
});

test("a commit row is an icon with the date as its tooltip, no 'commit' word and no visible date, author beside the headline", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    commits: [{ oid: "abc1234def", abbreviatedOid: "abc1234", headline: "the-headline", author: "alice", committedDate: "2026-05-01T10:00:00Z", url: "https://x/commit" }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const row = html.match(/<div class="commit">.*?<\/div>/s)?.[0] ?? "";

  expect(row).toContain(`<svg class="commit-icon"`);
  expect(row).toMatch(/title="[^"]*2026[^"]*"/);
  expect(row).toMatch(/aria-label="[^"]*2026[^"]*"/);
  expect(row).not.toContain(">commit<");
  expect(row.replace(/<svg.*?<\/svg>/s, "").replace(/(title|aria-label)="[^"]*"/g, "")).not.toMatch(/ago|2026|May/);
  expect(row.indexOf("the-headline")).toBeLessThan(row.indexOf("alice"));
});

test("a resolved review thread is collapsed and an open one is not", async () => {
  const thread = (resolved: boolean) => ({ resolved, outdated: false, comments: [{ author: "bob", body: "x", bodyHTML: "<p>x</p>", createdAt: "2026-05-03T10:00:00Z", url: "https://x", path: "a.ts", line: 1 }] });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { reviewThreads: [thread(true), thread(false)] }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<details class="thread resolved">`);
  expect(html).toContain(`<details class="thread" open>`);
});

test("GitHub's HTML for a body has its Item links pointed at local pages, with a hover-card hook", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    item: fullItem("acme/app", 5, { bodyHTML: `<p><a href="https://github.com/acme/app/pull/12">#12</a> <a href="https://example.com/x">x</a></p>` }),
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`href="/item/acme/app/12" data-gh-item="acme/app#12"`);
  expect(html).toContain(`href="https://example.com/x"`);
});

test("a long body renders whole with no box of its own, so the page scrolls it", async () => {
  const body = "x".repeat(20_001);
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { item: fullItem("acme/app", 5, { body, bodyHTML: `<p>${body}</p>` }) }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<div class="md"><p>${body}</p></div>`);
  expect(html).not.toContain(`class="md long"`);
  expect(html).not.toContain(`<pre class="body">`);
});

test("a body GitHub rendered nothing for falls back to its escaped text, not a blank box", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    item: fullItem("acme/app", 5, { body: "Untrusted <b>text</b>", bodyHTML: "" }),
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<div class="md"><pre class="body">Untrusted &lt;b&gt;text&lt;/b&gt;</pre></div>`);
});

test("an Item number is plain decimal digits from 1: the page, its hover data and a write route all answer 404", async () => {
  const { handler } = app();

  for (const n of ["1e3", "0x10", "+1", "1.0", "01", "0", "-1", "abc", "99999999999999999999"]) {
    const page = await get(handler, `/item/acme/app/${n}`);
    const hover = await get(handler, `/api/item/acme/app/${n}`);
    const write = await post(handler, `/api/agent/pr-body/acme/app/${n}`);
    expect([page.status, hover.status, write.status]).toEqual([404, 404, 404]);
  }
});

const withItem = (item: ListedPR): ItemDetail => detail(item.repo, item.number, { item: { ...item, bodyHTML: `<p>${item.body}</p>` } });

/** The Relation Graph's data, read back from the page the way the client reads it. */
const graphOf = (html: string) => {
  const match = /<script type="application\/json" id="graph-data">(.*?)<\/script>/s.exec(html);
  return match ? (JSON.parse(match[1]!) as { focus: string; nodes: Array<{ id: string; kind: string | null; state: string | null; title: string }>; edges: Array<{ source: string; target: string; closing: boolean }> }) : null;
};

test("the Relation Graph draws a Link that only a comment writes", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const ok = (data: unknown) => ({ status: 200, body: JSON.stringify(data), stderr: "", headers: {} });
  const runner: GhRunner = async (args) => {
    if (!args.includes("graphql")) return ok([]);
    return ok({
      data: {
        repository: {
          nameWithOwner: "acme/app",
          pullRequest: {
            number: 1,
            title: "Add gizmo",
            state: "OPEN",
            url: "https://github.com/acme/app/pull/1",
            updatedAt: "2026-05-01T09:00:00Z",
            body: "Body",
            author: { login: "owner" },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ author: { login: "owner" }, body: "The remaining work is tracked in #2", createdAt: "2026-05-01T09:00:00Z", url: "u" }],
            },
            reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            statusCheckRollup: null,
            commits: { nodes: [] },
          },
        },
      },
    });
  };
  store.putItem("acme/app", 1, await fetchItem("acme/app", "pr", 1, runner));

  const graph = graphOf(await (await get(handler, "/item/acme/app/1")).text())!;

  expect(graph.edges).toEqual([{ source: "acme/app#1", target: "acme/app#2", closing: false }]);
});

test("the Relation Graph has the focus, its Link targets and the cached Items that link to it, with closing flags", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const links = [{ repo: "acme/app", number: 2, closing: true }, { repo: "acme/app", number: 3, closing: false }];
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 2, { title: "Cached target", state: "MERGED" }), pr("acme/app", 5, { links: [{ repo: "ACME/app", number: 1, closing: true }] })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links })));

  const html = await (await get(handler, "/item/acme/app/1")).text();
  const graph = graphOf(html)!;

  expect(graph.focus).toBe("acme/app#1");
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(["acme/app#1", "acme/app#2", "acme/app#3", "acme/app#5"]);
  expect(graph.nodes.find((node) => node.id === "acme/app#2")).toMatchObject({ kind: "pr", state: "MERGED", title: "Cached target" });
  expect(graph.nodes.find((node) => node.id === "acme/app#3")).toMatchObject({ kind: null, state: null }); // not cached: neutral
  expect(graph.edges).toContainEqual({ source: "acme/app#1", target: "acme/app#2", closing: true });
  expect(graph.edges).toContainEqual({ source: "acme/app#1", target: "acme/app#3", closing: false });
  expect(graph.edges).toContainEqual({ source: "acme/app#5", target: "acme/app#1", closing: true });
  expect(html).not.toContain("one hop");
  expect(html).toContain(`<details class="graph-legend"><summary>Legend</summary>`); // collapsed: no `open`
});

test("the graph legend speaks the app icon's language: rounded square PR, circle Issue, ink hub, thick solid closing stem, thin dashed mention", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 2, closing: true }] })));

  const html = await (await get(handler, "/item/acme/app/1")).text();
  const legend = /<details class="graph-legend">.*?<\/details>/s.exec(html)?.[0] ?? "";

  expect(legend).toContain("pull request");
  expect(legend).toContain("issue");
  expect(legend).toContain("this Item");
  expect(legend).toContain("closes");
  expect(legend).toContain("mentions");
  expect(legend).toContain(`<rect x="-6" y="-6" width="12" height="12" rx="2.6"`); // 22% corners, as the icon's square
  expect(legend).toContain(`<circle r="6"`); // an Issue
  expect(legend).toContain(`<circle r="9" style="fill:var(--ink)"`); // the focus Item is the hub
  expect(legend).toContain(`class="edge closing"`);
  expect(legend).toContain(`class="edge mention"`);
  expect(legend).not.toContain("arrow"); // the edges carry no arrowhead any more
});

for (const closings of [[true, false], [false, true]]) {
  test(`duplicate outgoing Links to one Item, mixed casing, closing ${closings.join(" then ")}: one closing edge`, async () => {
    const { store, handler } = app();
    store.track("acme/app");
    const links = [
      { repo: "acme/app", number: 2, closing: closings[0]! },
      { repo: "ACME/App", number: 2, closing: closings[1]! },
    ];
    store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links })));

    const graph = graphOf(await (await get(handler, "/item/acme/app/1")).text())!;

    expect(graph.edges).toEqual([{ source: "acme/app#1", target: "acme/app#2", closing: true }]);
  });
}

test("duplicate incoming Links, plain then closing, make one closing edge", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const links = [{ repo: "acme/app", number: 1, closing: false }, { repo: "ACME/app", number: 1, closing: true }];
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 5, { links })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 7, closing: false }] })));

  const graph = graphOf(await (await get(handler, "/item/acme/app/1")).text())!;

  expect(graph.edges).toContainEqual({ source: "acme/app#5", target: "acme/app#1", closing: true });
  expect(graph.edges.filter((edge) => edge.source === "acme/app#5")).toHaveLength(1);
});

test("a Link into an untracked repository is a node and never a fetch", async () => {
  const asked: string[] = [];
  const { store, handler } = app({ poller: fakePoller(["acme/app"], { onRefreshItem: (repo) => asked.push(repo) }) });
  store.track("acme/app");
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "other/thing", number: 8, closing: false }] })));

  const html = await (await get(handler, "/item/acme/app/1")).text();

  expect(graphOf(html)!.nodes.map((node) => node.id)).toContain("other/thing#8");
  expect(asked.every((repo) => repo === "acme/app")).toBe(true);
});

test("an Item with no Links says so instead of drawing an empty canvas", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1)));

  const html = await (await get(handler, "/item/acme/app/1")).text();

  expect(html).toContain(`<p class="muted">No linked Items</p>`);
  expect(graphOf(html)).toBeNull();
  expect(html).not.toContain(`id="graph"`);
});

test("a title with </script> cannot break out of the graph's JSON block", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const evil = `</script><img src=x onerror=alert(1)><!--`;
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 2, { title: evil })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 2, closing: false }] })));

  const html = await (await get(handler, "/item/acme/app/1")).text();
  const block = html.slice(html.indexOf(`id="graph-data">`));

  expect(block.slice(0, block.indexOf("</script>"))).toContain("\\u003c/script>");
  expect(html).not.toContain("<img src=x");
  expect(graphOf(html)!.nodes.find((node) => node.id === "acme/app#2")!.title).toBe(evil);
});

test("the Search picker's data comes from the cached listings, and no repository is refreshed", async () => {
  const poller = fakePoller(["acme/app"]);
  const { store, handler } = app({ poller });
  store.track("acme/app");
  store.putRepo("acme/app", {
    ...listing("acme/app", [pr("acme/app", 7, { title: "Fix the parser" })]),
    openIssues: [issue("acme/app", 12, { title: "Parser drops a byte" })],
    closedPRsLast30Days: [pr("acme/app", 3, { title: "Old parser", state: "MERGED" })],
  });

  const response = await get(handler, "/api/search?q=parser");
  const groups = await response.json();

  expect(response.status).toBe(200);
  expect(groups.pullRequests.map((hit: { number: number; href: string }) => [hit.number, hit.href])).toEqual([
    [7, "/item/acme/app/7"],
    [3, "/item/acme/app/3"],
  ]);
  expect(groups.issues.map((hit: { number: number }) => hit.number)).toEqual([12]);
  expect(groups.repositories).toEqual([]);
  expect(poller.refreshed).toEqual([]);
});

test("a Search hit carries the draft flag, so a draft row marks itself", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { isDraft: true })], {
    closedPRsLast30Days: [
      pr("acme/app", 3, { state: "MERGED" }),
      pr("acme/app", 4, { state: "CLOSED", isDraft: true }),
    ],
  }));

  const groups = await (await get(handler, "/api/search?q=PR")).json();
  const marks = new Map<number, [string, boolean]>(
    groups.pullRequests.map((hit: { number: number; state: string; isDraft: boolean }) => [hit.number, [hit.state, hit.isDraft]]),
  );

  expect(marks.get(7)).toEqual(["OPEN", true]);
  expect(marks.get(3)).toEqual(["MERGED", false]);
  expect(marks.get(4)).toEqual(["CLOSED", true]);
});

test("a never-fetched Tracked Repository is still found by name, without a fetch", async () => {
  const poller = fakePoller(["acme/new"]);
  const { store, handler } = app({ poller });
  store.track("acme/new");

  const groups = await (await get(handler, "/api/search?q=new")).json();

  expect(groups.repositories.map((hit: { href: string }) => hit.href)).toEqual(["/repo/acme/new"]);
  expect(groups.pullRequests).toEqual([]);
  expect(poller.refreshed).toEqual([]);
});

test("the sidebar opens the Search picker above Home, and every page carries the dialog", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  const html = await (await get(handler, "/")).text();
  const entry = html.slice(html.indexOf(`id="search-open"`), html.indexOf(`class="home-link`));

  expect(html).toContain(`id="search-open"`);
  expect(entry).toContain("⌘K");
  expect(html.indexOf(`id="search-open"`)).toBeLessThan(html.indexOf(`class="home-link`));
  expect(html).toContain(`<dialog class="search-modal" id="search-modal"`);
  expect(html).toContain(`role="dialog" aria-modal="true"`);
  // A `type="search"` field eats the first Escape to clear itself, so one Esc would not close.
  const input = html.slice(html.indexOf(`id="search-input"`), html.indexOf(`id="search-hint"`));
  expect(input).toContain(`type="text"`);
  expect(input).not.toContain(`type="search"`);
  // The dialog's own aria-label names the dialog; the field needs a name of its own, and a
  // placeholder is not one. `name` so a search engine's form field is still identifiable.
  expect(input).toContain(`aria-label="Search"`);
  expect(input).toContain(`name="q"`);
  expect(html).toContain(`role="combobox"`);
  expect(html).toContain(`role="listbox"`);
});

test("every page opens with a skip link that targets the content column", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  const html = await (await get(handler, "/")).text();
  const afterBody = html.slice(html.indexOf("<body>") + "<body>".length);

  expect(afterBody.trimStart().startsWith(`<a class="skip-link" href="#main">Skip to content</a>`)).toBe(true);
  expect(html).toContain(`<main class="shell" id="main" tabindex="-1">`);
});

test("the browser chrome names the stylesheet's light and dark backgrounds", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  const html = await (await get(handler, "/")).text();
  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));

  expect(head).toContain(`<meta name="theme-color" content="${THEME_COLOR.light}" media="(prefers-color-scheme: light)">`);
  expect(head).toContain(`<meta name="theme-color" content="${THEME_COLOR.dark}" media="(prefers-color-scheme: dark)">`);
});

test("the Home link shows the ⌘⇧H shortcut the way Search shows ⌘K, and names it for assistive tech", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  const html = await (await get(handler, "/")).text();
  const link = html.slice(html.indexOf(`class="home-link`), html.indexOf(`class="nav-label`));

  expect(link).toContain(`title="Home (⌘⇧H)"`);
  expect(link).toContain(`aria-keyshortcuts="Meta+Shift+H Control+Shift+H"`);
  expect(link).toContain(`<span class="hint">⌘⇧H</span>`);
});

test("the sidebar rail draws the toggle, Search and Home from one octicon family", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  const html = await (await get(handler, "/")).text();
  const toggle = html.slice(html.indexOf(`id="sidebar-toggle"`), html.indexOf(`<nav class="sidebar-nav"`));
  const search = html.slice(html.indexOf(`id="search-open"`), html.indexOf(`class="home-link`));
  const home = html.slice(html.indexOf(`class="home-link`), html.indexOf(`class="nav-label`));

  // Three octicons at one size, so the collapsed rail reads as one family.
  expect(toggle).toContain(`<svg viewBox="0 0 16 16"`);
  expect(search).toContain(`<svg viewBox="0 0 16 16"`);
  expect(home).toContain(`<svg viewBox="0 0 16 16"`);
  // The home glyph was a font character, which no font family could align with the octicons.
  expect(html).not.toContain("⌂");
});

/* ---------- Copilot: one icon per PR, one click asks for a balanced review ---------- */

/** The opening tag of whatever carries `marker`: its class, title and disabled state. */
const tagOf = (html: string, marker: string): string => {
  const at = html.indexOf(marker);
  return at === -1 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};

/** Every Agent Session turn's opening tag, in page order, so a test can count runs and pick one by route. */
const runsOf = (page: string): string[] =>
  [...page.matchAll(/<li class="thread-turn thread-owner thread-run[^>]*>/g)].map((match) => match[0]);
const runOf = (page: string, path: string): string => runsOf(page).find((tag) => tag.includes(path)) ?? "";

/** The commands a page's composer carries, as the hidden data under it names them. */
const carried = (page: string): Array<{ command: string; path: string; opens?: string }> =>
  [...page.matchAll(/<span data-thread-command="([^"]+)" data-thread-post="([^"]+)"(?: data-thread-opens="([^"]+)")?><\/span>/g)].map(
    (match) => ({ command: match[1] ?? "", path: match[2] ?? "", ...(match[3] === undefined ? {} : { opens: match[3] }) }),
  );

/** The app's own origin: a real browser POST reaches a loopback Host and names it in Origin. */
const HERE = "http://127.0.0.1:4747";
const post = (handler: ReturnType<typeof app>["handler"], path: string, headers: Record<string, string> = {}) =>
  handler(new Request(`${HERE}${path}`, { method: "POST", headers: { origin: HERE, ...headers } }));
const del = (handler: ReturnType<typeof app>["handler"], path: string, headers: Record<string, string> = {}) =>
  handler(new Request(`${HERE}${path}`, { method: "DELETE", headers: { origin: HERE, ...headers } }));

test("a PR Copilot never reviewed offers a request in the icon slot beside the flags", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const row = (await (await get(handler, "/")).text()).split(`<div class="pr-row">`)[1] ?? "";
  const button = tagOf(row, `data-copilot="acme/busy#7"`);

  expect(button).toContain(`<button class="copilot" type="button"`);
  expect(button).toContain(`title="Request Copilot review"`);
  expect(button).toContain(`aria-label="Request Copilot review"`);
  expect(button).not.toContain("disabled");
});

for (const [verdict, label] of [
  ["green", "Copilot: Approval recommended"],
  ["blue", "Copilot: Needs a closer look"],
  ["yellow", "Copilot: Changes recommended"],
] as const) {
  test(`a ${verdict} Verdict colours the icon and names it`, async () => {
    const { store, handler } = app();
    store.track("acme/busy");
    store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { copilot: { verdict, pending: false } })]));

    const row = (await (await get(handler, "/")).text()).split(`<div class="pr-row">`)[1] ?? "";
    const button = tagOf(row, `data-copilot="acme/busy#7"`);

    expect(button).toContain(`class="copilot ${verdict}"`);
    expect(button).toContain(`title="${label}"`);
    expect(button).toContain(`aria-label="${label}"`);
    expect(button).not.toContain("disabled");
  });
}

test("a pending review request shows the pending look on a disabled button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { copilot: { verdict: null, pending: true } })]));

  const row = (await (await get(handler, "/")).text()).split(`<div class="pr-row">`)[1] ?? "";
  const button = tagOf(row, `data-copilot="acme/busy#7"`);

  expect(button).toContain(`class="copilot pending"`);
  expect(button).toContain(`title="Copilot: review pending"`);
  expect(button).toContain("disabled");
});

test("the owner's own draft offers no request button and shows only a status it has", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, { isDraft: true, copilot: { verdict: "yellow", pending: false } }),
      pr("acme/busy", 8, { isDraft: true }),
      pr("acme/busy", 9, { isDraft: true, inFlight: false }),
    ]),
  );

  const [own, quiet, someoneElses] = (await (await get(handler, "/repo/acme/busy")).text()).split(`<div class="pr-row">`).slice(1);

  expect(own).toContain(`<span class="copilot yellow" role="img" title="Copilot: Changes recommended"`);
  expect(own).not.toContain("data-copilot");
  expect(quiet).toContain(`<span class="pr-copilot" aria-hidden="true"></span>`);
  expect(quiet).not.toContain("data-copilot");
  expect(someoneElses).toContain(`data-copilot="acme/busy#9"`);
});

test("the PR page's header carries the same icon", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { copilot: { verdict: "green", pending: false } }));

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const button = tagOf(html, `data-copilot="acme/app#5"`);

  expect(button).toContain(`class="copilot green"`);
  expect(button).toContain(`title="Copilot: Approval recommended"`);
});

test("a PR page whose cached detail has no Copilot status still shows the icon slot", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5)); // a row cached before Copilot status existed

  const html = await (await get(handler, "/item/acme/app/5")).text();
  const button = tagOf(html, `data-copilot="acme/app#5"`);

  expect(button).toContain(`<button class="copilot" type="button"`);
  expect(button).toContain(`title="Request Copilot review"`);
});

test("the owner's own draft is recognised whatever the case of the login", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem(
    "acme/app",
    5,
    detail("acme/app", 5, {
      item: fullItem("acme/app", 5, { author: "Owner", isDraft: true }),
      copilot: { verdict: null, pending: false },
    }),
  );

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).not.toContain("data-copilot");
});

test("the owner's own draft PR page shows the status, never the request button", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem(
    "acme/app",
    5,
    detail("acme/app", 5, {
      item: fullItem("acme/app", 5, { author: "owner", isDraft: true }),
      copilot: { verdict: "green", pending: false },
    }),
  );

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<span class="copilot green" role="img" title="Copilot: Approval recommended"`);
  expect(html).not.toContain("data-copilot");
});

test("a merged PR on the Repo page offers no request button", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  // A listing cached before the merge still holds the row, and Copilot has no status for a
  // merged PR, so nothing in it can be asked for.
  store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7), pr("acme/app", 3, { state: "MERGED", inFlight: false, copilot: null })]));

  const body = await (await get(handler, "/repo/acme/app")).text();

  expect(body).toContain(`data-copilot="acme/app#7"`);
  expect(body).not.toContain(`data-copilot="acme/app#3"`);
});

test("a closed PR's page offers no request button", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { item: fullItem("acme/app", 5, { state: "CLOSED", copilot: null }) }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).not.toContain("data-copilot");
});

test("a POST on a tracked PR asks the injected runner, then refreshes the Item and its repository", async () => {
  const requested: Array<[string, number]> = [];
  const refreshed: string[] = [];
  const poller = fakePoller(["acme/busy"], {
    onRefresh: (repo) => refreshed.push(repo),
    onRefreshItem: (repo, kind, number) => refreshed.push(`${repo}:${kind}:${number}`),
  });
  const { store: s, handler } = app({
    poller,
    copilotReview: async (repo, number) => {
      requested.push([repo, number]);
      return { status: "requested" };
    },
  });
  s.track("acme/busy");

  const res = await post(handler, "/api/copilot-review/acme/busy/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "requested" });
  expect(requested).toEqual([["acme/busy", 7]]);
  expect(refreshed).toEqual(["acme/busy:pr:7", "acme/busy"]);
});

test("a POST on a repository outside the Allowlist is a 404 and never reaches the runner", async () => {
  let calls = 0;
  const { handler } = app({
    copilotReview: async () => {
      calls++;
      return { status: "requested" };
    },
  });

  const untracked = await post(handler, "/api/copilot-review/other/thing/7");
  const nonsense = await post(handler, "/api/copilot-review/other/thing/seven");

  expect(untracked.status).toBe(404);
  expect(nonsense.status).toBe(404);
  expect(calls).toBe(0);
});

test("a Copilot 409 comes back as the pending status", async () => {
  const { store: s, handler } = app({ copilotReview: async () => ({ status: "already-pending" }) });
  s.track("acme/busy");

  const res = await post(handler, "/api/copilot-review/acme/busy/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "already-pending" });
});

test("a refused request keeps GitHub's message and refreshes nothing", async () => {
  const poller = fakePoller(["acme/busy"]);
  const { store: s, handler } = app({
    poller,
    copilotReview: async () => ({ status: "error", message: "HTTP 422: INVALID_REVIEW_EFFORT" }),
  });
  s.track("acme/busy");

  const res = await post(handler, "/api/copilot-review/acme/busy/7");

  expect(await res.json()).toEqual({ status: "error", message: "HTTP 422: INVALID_REVIEW_EFFORT" });
  expect(poller.refreshed).toEqual([]);
});

test("the Copilot route takes POST from this origin only", async () => {
  let calls = 0;
  const { store: s, handler } = app({
    copilotReview: async () => {
      calls++;
      return { status: "requested" };
    },
  });
  s.track("acme/busy");

  const read = await get(handler, "/api/copilot-review/acme/busy/7");
  const foreign = await post(handler, "/api/copilot-review/acme/busy/7", { origin: "https://elsewhere.example" });

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
  expect(foreign.status).toBe(403);
  expect(calls).toBe(0);
});

test("every refused POST shape is a 403 that never asks Copilot", async () => {
  let calls = 0;
  const { store: s, handler } = app({
    copilotReview: async () => {
      calls++;
      return { status: "requested" };
    },
  });
  s.track("acme/busy");
  const path = "/api/copilot-review/acme/busy/7";
  const raw = (url: string, headers: Record<string, string>) => handler(new Request(url, { method: "POST", headers }));

  const answers = [
    await raw(`${HERE}${path}`, {}), // no Origin at all
    await raw(`${HERE}${path}`, { origin: "null" }), // sandboxed iframe, data: or file: page
    await raw(`${HERE}${path}`, { origin: "http://" }), // malformed
    await raw(`${HERE}${path}`, { origin: "https://elsewhere.example" }), // another page
    await raw(`http://evil.test:4747${path}`, { origin: "http://evil.test:4747" }), // DNS rebinding
    await raw(`${HERE}${path}`, { origin: HERE, "sec-fetch-site": "cross-site" }),
  ];

  expect(answers.map((res) => res.status)).toEqual([403, 403, 403, 403, 403, 403]);
  expect(calls).toBe(0);
});

/* ---------- Update branch: the app's second write, one click, no confirm ---------- */

/** Merge data that earns the button on an open PR: behind its base, updatable by the owner. */
const behindMerge: Pick<ItemDetail, "merge"> = { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } };

const behind = (repo: string, number: number): ItemDetail => detail(repo, number, behindMerge);

/** GitHub's update-branch commit: the head the page must see before it reloads. */
const mergedHead: Commit = {
  oid: "merged-head",
  abbreviatedOid: "merged",
  headline: "Merge branch 'main' into widget",
  author: "owner",
  committedDate: "2026-12-02T15:00:00Z",
  url: "https://github.com/acme/busy/commit/merged-head",
};

/** The same PR once GitHub's update landed: a new head, no longer behind its base, so no button. */
const notBehind = (repo: string, number: number): ItemDetail =>
  detail(repo, number, { merge: { mergeable: "MERGEABLE", status: "BLOCKED", viewerCanUpdateBranch: true }, commits: [mergedHead] });

test("a POST on a tracked, open PR updates its branch, waits for GitHub's merge to land, then forces the Item's refresh", async () => {
  const asked: Array<[string, number]> = [];
  const refreshed: string[] = [];
  let landed: (() => void) | null = null;
  const poller = fakePoller(["acme/busy"], {
    onRefresh: (repo) => refreshed.push(`repo:${repo}`),
    onRefreshItem: (repo, kind, number, force) => {
      refreshed.push(`${repo}:${kind}:${number}:force=${force}`);
      // GitHub had already landed this one: the first read after the write sees the new head.
      landed?.();
    },
  });
  const { store: s, handler } = app({
    poller,
    updateBranch: async (repo, number) => {
      asked.push([repo, number]);
      return { status: "updated" };
    },
  });
  landed = () => s.putItem("acme/busy", 7, notBehind("acme/busy", 7));
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const res = await post(handler, "/api/update-branch/acme/busy/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "updated" });
  expect(asked).toEqual([["acme/busy", 7]]);
  expect(refreshed).toEqual(["acme/busy:pr:7:force=true"]);
});

test("an update GitHub has not landed by the wait's end answers queued, after a bounded wait", async () => {
  let reads = 0;
  const poller = fakePoller(["acme/busy"], { onRefreshItem: () => reads++ });
  const { store: s, handler, clock } = app({ poller, updateBranch: async () => ({ status: "updated" }) });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const asked = clock();
  const res = await post(handler, "/api/update-branch/acme/busy/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "queued" });
  // A few reads, ten seconds at the outside: the click never hangs on GitHub's schedule.
  expect(reads).toBeGreaterThan(1);
  expect(reads).toBeLessThanOrEqual(5);
  expect(clock() - asked).toBeLessThan(10 * 1000);
});

test("the read after a queued update sees GitHub's new head before the page reloads, so no Update branch button comes back", async () => {
  // What the owner met: the write answers "updated" while the read right after it still reports
  // the old head as BEHIND. GitHub's merge lands a moment later, on the next read.
  let reads = 0;
  let landed: (() => void) | null = null;
  const poller = fakePoller(["acme/busy"], {
    onRefreshItem: () => {
      reads++;
      if (reads === 2) landed?.();
    },
  });
  const { store: s, handler } = app({ poller, updateBranch: async () => ({ status: "updated" }) });
  landed = () => s.putItem("acme/busy", 7, notBehind("acme/busy", 7));
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const res = await post(handler, "/api/update-branch/acme/busy/7");

  expect(await res.json()).toEqual({ status: "updated" });
  expect(reads).toBe(2);
  const page = await (await get(handler, "/item/acme/busy/7")).text();
  expect(page).not.toContain("data-update-branch");
});

test("the update route refuses an untracked repository, a merged or closed PR and an issue, and never reaches the runner", async () => {
  let calls = 0;
  const { store: s, handler } = app({
    updateBranch: async () => {
      calls++;
      return { status: "updated" };
    },
  });
  s.track("acme/busy");
  // Behind its base and updatable by the owner: only the state keeps these out.
  s.putItem("acme/busy", 7, detail("acme/busy", 7, { item: fullItem("acme/busy", 7, { state: "MERGED" }), ...behindMerge }));
  s.putItem("acme/busy", 8, detail("acme/busy", 8, { item: fullItem("acme/busy", 8, { state: "CLOSED" }), ...behindMerge }));
  s.putItem("acme/busy", 3, detail("acme/busy", 3, { item: fullIssue("acme/busy", 3) }));

  const untracked = await post(handler, "/api/update-branch/other/thing/7");
  const merged = await post(handler, "/api/update-branch/acme/busy/7");
  const closed = await post(handler, "/api/update-branch/acme/busy/8");
  const numberless = await post(handler, "/api/update-branch/acme/busy/3");

  expect([untracked.status, merged.status, closed.status, numberless.status]).toEqual([404, 404, 404, 404]);
  expect(calls).toBe(0);
});

test("a conflict answers 409 with GitHub's words, and refreshes nothing", async () => {
  const refreshed: string[] = [];
  const poller = fakePoller(["acme/busy"], {
    onRefresh: (repo) => refreshed.push(`repo:${repo}`),
    onRefreshItem: (repo, kind, number) => refreshed.push(`${repo}:${kind}:${number}`),
  });
  const { store: s, handler } = app({
    poller,
    updateBranch: async () => ({ status: "conflict", message: "Pull request has merge conflicts" }),
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const res = await post(handler, "/api/update-branch/acme/busy/7");

  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ status: "conflict", message: "Pull request has merge conflicts" });
  expect(refreshed).toEqual([]);
});

test("a rate limit answers 502 with the message the client shows inline, and stops the poller", async () => {
  const resetAt = new Date("2026-12-01T01:00:00Z");
  const poller = fakePoller(["acme/busy"]);
  const { store: s, handler } = app({
    poller,
    updateBranch: async () => {
      throw new RateLimited(resetAt, "GitHub rate limit: API rate limit exceeded");
    },
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const res = await post(handler, "/api/update-branch/acme/busy/7");

  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ status: "error", message: "GitHub rate limit: API rate limit exceeded" });
  // The write met the limit too: no further GitHub call until it resets.
  expect(poller.backedOff.map((error) => error.resetAt)).toEqual([resetAt]);
});

test("the update route takes POST from this origin only", async () => {
  let calls = 0;
  const { store: s, handler } = app({
    updateBranch: async () => {
      calls++;
      return { status: "updated" };
    },
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const read = await get(handler, "/api/update-branch/acme/busy/7");
  const foreign = await post(handler, "/api/update-branch/acme/busy/7", { origin: "https://elsewhere.example" });

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
  expect(foreign.status).toBe(403);
  expect(calls).toBe(0);
});

test("a PR that is behind its base, and whose branch the owner may update, shows the button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, behind("acme/busy", 7));

  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const button = tagOf(page, `data-update-branch="acme/busy#7"`);

  expect(button).toContain(`<button class="branch-update" type="button"`);
  expect(button).toContain(`title="Update branch"`);
  expect(button).toContain(`aria-label="Update branch"`);
  expect(page).toContain("Update branch</button>");
});

test("a PR that is not behind, one the owner may not push to, a merged or closed PR, and one with no merge state show no button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, detail("acme/busy", 7, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));
  store.putItem("acme/busy", 8, detail("acme/busy", 8, { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: false } }));
  // Behind and updatable, so only the state can keep the button off these two.
  store.putItem("acme/busy", 9, detail("acme/busy", 9, { item: fullItem("acme/busy", 9, { state: "MERGED" }), ...behindMerge }));
  store.putItem("acme/busy", 10, detail("acme/busy", 10, { item: fullItem("acme/busy", 10, { state: "CLOSED" }), ...behindMerge }));
  store.putItem("acme/busy", 11, detail("acme/busy", 11, { merge: null }));
  // Conflicting and closed: no link to GitHub's conflict page either.
  store.putItem("acme/busy", 12, detail("acme/busy", 12, {
    item: fullItem("acme/busy", 12, { state: "CLOSED" }),
    merge: { mergeable: "CONFLICTING", status: "BEHIND", viewerCanUpdateBranch: true },
  }));

  const pages = await Promise.all([7, 8, 9, 10, 11, 12].map(async (number) => (await get(handler, `/item/acme/busy/${number}`)).text()));

  expect(pages.map((page) => page.includes("data-update-branch"))).toEqual([false, false, false, false, false, false]);
  expect(pages.map((page) => page.includes("Conflicts with base"))).toEqual([false, false, false, false, false, false]);
});

test("a cached detail from before merge state was fetched renders, without the button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  // A detail cached before `merge` existed has no field at all, not a null one.
  const legacy = { ...detail("acme/busy", 7) } as Partial<ItemDetail>;
  delete legacy.merge;
  store.putItem("acme/busy", 7, legacy as ItemDetail);

  const res = await get(handler, "/item/acme/busy/7");
  const page = await res.text();

  expect(res.status).toBe(200);
  expect(page).toContain("Add the widget");
  expect(page).not.toContain("data-update-branch");
});

test("a PR that conflicts with its base says so, with GitHub's way to resolve it, instead of the button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, detail("acme/busy", 7, {
    merge: { mergeable: "CONFLICTING", status: "BEHIND", viewerCanUpdateBranch: true },
  }));

  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(page).toContain("Conflicts with base");
  expect(page).toContain(`<a class="branch-conflict" href="https://github.com/acme/busy/pull/7/conflicts" target="_blank" rel="noreferrer"`);
  expect(page).not.toContain("data-update-branch");
});

/* ---------- Update PR body: one Agent Session per PR, started from the page ---------- */

/** A runner that yields the script, or — for "in flight" — never ends, as a live run would not. */
interface FakeAgent extends AgentRunner {
  prompts: string[];
}

const fakeAgent = (events: AgentEvent[] | "in flight"): FakeAgent => {
  const prompts: string[] = [];
  return {
    prompts,
    run: (prompt, options) => {
      prompts.push(prompt);
      agentCwds.push(options.cwd);
      return events === "in flight"
        ? (async function* () {
            await new Promise<void>(() => {});
          })()
        : (async function* () {
            for (const event of events) yield event;
          })();
    },
  };
};

/** A run is driven in the background: a macrotask flush lands its finish after the response. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The PR the body write is about: the owner's own, open, from a branch called `widget`. */
const ownPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(repo, number, { item: fullItem(repo, number, { author: "owner" }), ...extra });

test("a POST on the owner's own open PR starts one Agent Session for that PR", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/busy#7");
  expect(agent.prompts[0]).toContain("`widget`");
  expect(agent.prompts[0]).toContain("https://github.com/acme/busy/pull/7");
});

test("the PR body route refuses a closed PR, someone else's PR, an issue, an untracked repository and a cross-origin POST", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { item: fullItem("acme/busy", 7, { state: "CLOSED" }) }));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8, { viewerDidAuthor: false }));
  s.putItem("acme/busy", 9, ownPr("acme/busy", 9, { item: fullIssue("acme/busy", 9) }));
  s.putItem("acme/busy", 10, ownPr("acme/busy", 10, { headRefName: null }));

  const closed = await post(handler, "/api/agent/pr-body/acme/busy/7");
  const notOwn = await post(handler, "/api/agent/pr-body/acme/busy/8");
  const anIssue = await post(handler, "/api/agent/pr-body/acme/busy/9");
  const noBranch = await post(handler, "/api/agent/pr-body/acme/busy/10");
  const untracked = await post(handler, "/api/agent/pr-body/other/thing/7");
  const foreign = await post(handler, "/api/agent/pr-body/acme/busy/7", { origin: "https://elsewhere.example" });

  expect([closed.status, notOwn.status, anIssue.status, noBranch.status, untracked.status]).toEqual([404, 404, 404, 404, 404]);
  expect(foreign.status).toBe(403);
  expect(agent.prompts).toHaveLength(0);
});

test("a PR closed since the last poll is refused, because the click reads it again first", async () => {
  const agent = fakeAgent([]);
  let asked = "";
  const { store: s, handler } = app({
    agentRunner: agent,
    poller: fakePoller(["acme/busy"], {
      // GitHub answers the forced read with a PR that closed after the page was rendered.
      onRefreshItem: (repo, kind, number, force) => {
        asked = `${repo}:${kind}:${number}:force=${force}`;
        s.putItem(repo, number, ownPr(repo, number, { item: fullItem(repo, number, { state: "CLOSED" }) }));
      },
    }),
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(asked).toBe("acme/busy:pr:7:force=true");
  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a PR body run is refused when the click's read of the PR fails, so no cache is judged", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent, poller: fakePoller(["acme/busy"], { itemRefreshFails: true }) });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const res = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(503);
  expect(await res.text()).toContain("GitHub could not be read");
  expect(agent.prompts).toHaveLength(0);
});

test("a head branch no command may carry hides the button and is refused before any run", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { headRefName: "feat/`x`;y" }));

  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const res = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(page).not.toContain("data-agent-session");
  expect(res.status).toBe(422);
  expect(await res.text()).toContain("legal branch name");
  expect(agent.prompts).toHaveLength(0);
});

test("a pr-body PR whose base branch is odd answers as missing, because that kind never carries the base", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { item: fullItem("acme/busy", 7, { state: "CLOSED" }), baseRefName: "bad..base" }));

  const res = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a second click of the kind already running is refused, and starts no second one", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const first = await post(handler, "/api/agent/pr-body/acme/busy/7");
  const again = await post(handler, "/api/agent/pr-body/acme/busy/7");

  expect(await first.json()).toEqual({ status: "running" });
  expect(again.status).toBe(409);
  expect(await again.text()).toContain("a pr-body run is already running for this pull request");
  expect(agent.prompts).toHaveLength(1);
});

test("the status route reports the run until it ends, and nothing for a PR never run", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8));

  const never = await get(handler, "/api/agent/pr-body/acme/busy/8");
  await post(handler, "/api/agent/pr-body/acme/busy/7");
  const running = await get(handler, "/api/agent/pr-body/acme/busy/7");

  expect(never.status).toBe(404);
  expect(await running.json()).toEqual({ status: "running" });
});

test("a run of an untracked repository is neither served nor listed, and keeps no record", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();
  s.untrack("acme/busy");

  expect((await get(handler, "/api/agent/pr-body/acme/busy/7")).status).toBe(404);
  expect(s.agentSessions()).toEqual([]);
});

test("an untrack and re-track with nothing read between them still forgets the run", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }, { type: "result", text: "old-run-result" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();

  // The owner removes the repository and adds it back, with no read of the run in between.
  s.untrack("acme/busy");
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const status = await get(handler, "/api/agent/pr-body/acme/busy/7");
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(status.status).toBe(404);
  expect(page).not.toContain("old-run-result");
  expect(s.agentSessions()).toEqual([]);
});

test("a run in flight across an untrack and re-track does not save its result back", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const agent: AgentRunner = {
    run: (_prompt, options) => {
      agentCwds.push(options.cwd);
      return (async function* () {
        await gate;
        yield { type: "result", text: "old-run-result" } satisfies AgentEvent;
      })();
    },
  };
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(handler, "/api/agent/pr-body/acme/busy/7");

  s.untrack("acme/busy");
  s.track("acme/busy");
  finish();
  await settle();

  expect(s.agentSessions()).toEqual([]);
  expect((await get(handler, "/api/agent/pr-body/acme/busy/7")).status).toBe(404);
});

test("a finished run forces the Item's refresh, so the new body shows without waiting", async () => {
  const refreshed: string[] = [];
  const poller = fakePoller(["acme/busy"], {
    onRefreshItem: (repo, kind, number, force) => refreshed.push(`${repo}:${kind}:${number}:force=${force}`),
  });
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]);
  const { store: s, handler } = app({ poller, agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();

  // One forced read before the run is allowed to start, one after it wrote the body.
  expect(refreshed).toEqual(["acme/busy:pr:7:force=true", "acme/busy:pr:7:force=true"]);
  expect(await (await get(handler, "/api/agent/pr-body/acme/busy/7")).json()).toEqual({ status: "done" });
});

test("a finished run survives a restart: the next server reads it back from the store", async () => {
  const agent = fakeAgent([
    { type: "session-id", id: "s-9" },
    { type: "result", text: "Rewrote the body" },
  ]);
  const first = app({ agentRunner: agent });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  await post(first.handler, "/api/agent/pr-body/acme/busy/7");
  await settle();

  const restarted = app({ store: first.store });
  const page = await (await get(restarted.handler, "/item/acme/busy/7")).text();

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body</span>`);
  expect(page).toContain("claude --resume s-9");
  expect(await (await get(restarted.handler, "/api/agent/pr-body/acme/busy/7")).json()).toEqual({ status: "done" });
});

test("each kind's gate decides the commands the composer carries, and Copilot's icon is not one", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  // Own and open: the body run always qualifies; the conflict run needs a conflict.
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  store.putItem("acme/busy", 8, conflictedPr("acme/busy", 8));

  const pages = await Promise.all([7, 8].map(async (number) => (await get(handler, `/item/acme/busy/${number}`)).text()));
  const plain = pages[0] as string;
  const conflicting = pages[1] as string;

  // One command per kind its gate allows, each carrying the route its POST goes to.
  expect(carried(plain)).toEqual([{ command: "/update-pr-body", path: "/api/agent/pr-body/acme/busy/7" }]);
  expect(plain).not.toContain("/api/agent/resolve-conflicts"); // nothing conflicts, so nothing offers it

  // A conflict adds the one other command: two, in the panel's order.
  expect(carried(conflicting)).toEqual([
    { command: "/update-pr-body", path: "/api/agent/pr-body/acme/busy/8" },
    { command: "/resolve-conflicts", path: "/api/agent/resolve-conflicts/acme/busy/8" },
  ]);
  expect(conflicting).toContain("Conflicts with base"); // the manual link stays
});

test("a PR no kind may start for carries no command at all", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7, { viewerDidAuthor: false }));
  store.putItem("acme/busy", 8, ownPr("acme/busy", 8, { item: fullItem("acme/busy", 8, { state: "CLOSED" }) }));
  store.putItem("acme/busy", 9, ownPr("acme/busy", 9, { item: fullIssue("acme/busy", 9) }));

  const pages = await Promise.all([7, 8, 9].map(async (number) => (await get(handler, `/item/acme/busy/${number}`)).text()));

  expect(pages.map((page) => carried(page))).toEqual([[], [], []]);
  expect(pages.map((page) => page.includes("data-agent-session"))).toEqual([false, false, false]);
});

test("the panel starts a run from the composer: no Agent menu, no chips and no confirm step", async () => {
  const { store, handler } = app({ implementation: () => WORK });
  store.track("acme/busy");
  store.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));
  store.putItem("acme/busy", 8, openIssue("acme/busy", 8));

  const pages = await Promise.all([7, 8].map(async (number) => (await get(handler, `/item/acme/busy/${number}`)).text()));

  for (const page of pages) {
    expect(page).not.toContain("agent-menu");
    expect(page).not.toContain("agent-chip");
    expect(page).not.toContain("agent-verb");
    expect(page).not.toContain("agent-confirm");
    expect(page).not.toContain("data-implement");
    expect(page).not.toContain("Rewrites this PR's body"); // no confirm step says what will happen
  }
});

test("a run still going shows as a running turn, and the panel's dot says so", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  // The owner's command, then one line that says it is still going; nothing dismisses a live run.
  expect(page).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(page).toContain(`<span class="thread-run-status running" role="status">running…</span>`);
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run running");
  expect(page).not.toContain("data-agent-dismiss");
  // A Thread with nothing said yet is not idle while one of its runs is: the dot says which is going.
  expect(page).toContain(`<span class="thread-dot running" role="img" aria-label="Agent Session running"`);
  // The other kind is still a command the panel carries.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body", "/resolve-conflicts"]);
});

test("a finished run shows its result line, what it was refused, and the command that resumes it", async () => {
  const agent = fakeAgent([
    { type: "session-id", id: "abc-123" },
    { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push origin main" }, message: "auto mode blocked this" } },
    // A denial the run only listed: no message, so the call itself is the line.
    { type: "denied", denial: { id: "t2", tool: "Edit", input: { file_path: "src/web/styles.ts" }, message: null } },
    // Neither a message nor an input: the tool alone is still worth reporting.
    { type: "denied", denial: { id: "t3", tool: "WebFetch", input: {}, message: null } },
    { type: "result", text: "Rewrote the body: the why, then the change" },
  ]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body: the why, then the change</span>`);
  expect(page).toContain("<code>Bash</code> auto mode blocked this");
  expect(page).toContain("<code>Edit</code> src/web/styles.ts");
  expect(page).toContain("<li><code>WebFetch</code></li>");
  expect(page).toContain(`<code>claude --resume abc-123</code>`);
  expect(page).toContain(`data-thread-copy="claude --resume abc-123"`);
  // One turn, done, with the ✕ that dismisses it: the command it answers to is its own bubble.
  expect(runsOf(page)).toHaveLength(1);
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run done");
  expect(page).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(page).toContain(`<button type="button" class="thread-dismiss" data-agent-dismiss`);
});

test("a run that failed says why, reports what it was refused, and offers no approval", async () => {
  const agent = fakeAgent([
    { type: "session-id", id: "abc-456" },
    { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push origin main" }, message: "auto mode blocked this" } },
    { type: "error", message: "the SDK stream ended" },
  ]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(page).toContain(`<span class="thread-run-status failed" role="status">the SDK stream ended</span>`);
  expect(page).toContain(`<ul class="thread-denials"><li><code>Bash</code> auto mode blocked this</li></ul>`);
  expect(page).toContain("claude --resume abc-456");
  expect(runOf(page, "/api/agent/pr-body/acme/busy/7")).toContain("thread-run failed");
  // Nothing is going and a run failed, so the dot says that rather than nothing.
  expect(page).toContain(`aria-label="Agent Session failed"`);
  expect(page).not.toContain("Approve");
});

/* ---------- The app icon: the head's links, the sidebar's logo and the routes that serve it ---------- */

test("every page's head links the app icon: the SVG first, the ico fallback, and the apple-touch-icon", async () => {
  const { handler } = app();
  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<link rel="icon" href="/icon.svg" type="image/svg+xml">`);
  expect(html).toContain(`<link rel="icon" href="/favicon.ico" sizes="32x32">`);
  expect(html).toContain(`<link rel="apple-touch-icon" href="/apple-touch-icon.png">`);
});

test("the brand is the app icon before the name, with no white square behind it", async () => {
  const { handler } = app();
  const html = await (await get(handler, "/")).text();
  const brand = /<a class="brand".*?<\/a>/s.exec(html)?.[0] ?? "";

  expect(brand).toContain(`<svg class="brand-icon" viewBox="0 0 64 64"`);
  expect(brand).toContain(`<circle cx="20" cy="20" r="9"`); // the hub
  expect(brand).toContain(`<rect x="42" y="14.5" width="11" height="11" rx="2.4"`); // the PR square
  expect(brand).not.toContain(`fill="#ffffff"`);
  expect(brand).toContain(`<span class="brand-name">Forge View</span>`);
});

test("the favicon, the SVG icon and the apple-touch-icon are served with their own content types", async () => {
  const { handler } = app();

  const favicon = await get(handler, "/favicon.ico");
  expect(favicon.status).toBe(200);
  expect(favicon.headers.get("content-type")).toBe("image/x-icon");

  const svg = await get(handler, "/icon.svg");
  expect(svg.status).toBe(200);
  expect(svg.headers.get("content-type")).toBe("image/svg+xml");
  expect(await svg.text()).toContain(`#1b2a3d`); // the icon's ink

  const apple = await get(handler, "/apple-touch-icon.png");
  expect(apple.status).toBe(200);
  expect(apple.headers.get("content-type")).toBe("image/png");

  expect((await get(handler, "/icon.png")).status).toBe(404);
});

/* ---------- Resolve conflicts: the same machinery, one kind over ---------- */

/** The PR a conflict run is about: the owner's own, open, `widget` conflicting with `main`. */
const conflictedPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  ownPr(repo, number, { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false }, ...extra });

const RESOLVE = "/api/agent/resolve-conflicts/acme/busy";

test("a POST on the owner's own conflicting PR starts one run that merges the base into its head", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(handler, `${RESOLVE}/7`);

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/busy#7");
  expect(agent.prompts[0]).toContain("head branch `widget`");
  expect(agent.prompts[0]).toContain("base branch `main`");
  expect(agent.prompts[0]).toContain("git merge origin/'main'");
  expect(agent.prompts[0]).toContain("git push origin HEAD:'widget'");
});

test("the resolve route refuses a forked PR, a PR whose head is its base, and a PR it may not touch, and starts nothing", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 8, conflictedPr("acme/busy", 8, { viewerDidAuthor: false }));
  s.putItem("acme/busy", 9, conflictedPr("acme/busy", 9, { item: fullItem("acme/busy", 9, { state: "CLOSED" }) }));
  // Open and the owner's, so only the merge state can refuse it.
  s.putItem("acme/busy", 10, ownPr("acme/busy", 10, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
  s.putItem("acme/busy", 11, conflictedPr("acme/busy", 11, { headRefName: "feat/`x`;y" }));
  s.putItem("acme/busy", 12, conflictedPr("acme/busy", 12, { baseRefName: "--force" }));
  // A fork's PR: `origin` is upstream, so a push of its head would land in the wrong repository.
  s.putItem("acme/busy", 13, conflictedPr("acme/busy", 13, { isCrossRepository: true }));
  // A fork PR whose head shares the base name would push `HEAD` onto the base branch itself.
  s.putItem("acme/busy", 14, conflictedPr("acme/busy", 14, { headRefName: "main", isCrossRepository: true }));

  const statuses = await Promise.all([8, 9, 10, 11, 12, 13, 14].map(async (number) => (await post(handler, `${RESOLVE}/${number}`)).status));
  const untracked = await post(handler, "/api/agent/resolve-conflicts/other/thing/7");
  const foreign = await post(handler, `${RESOLVE}/7`, { origin: "https://elsewhere.example" });

  expect(statuses).toEqual([404, 404, 404, 422, 422, 404, 404]);
  expect(untracked.status).toBe(404);
  expect(foreign.status).toBe(403);
  expect(agent.prompts).toHaveLength(0);
});

test("a conflict fixed since the last poll is refused, because the click reads the PR again first", async () => {
  const agent = fakeAgent([]);
  let asked = "";
  const { store: s, handler } = app({
    agentRunner: agent,
    poller: fakePoller(["acme/busy"], {
      // GitHub answers the forced read with a PR that stopped conflicting since the page was drawn.
      onRefreshItem: (repo, kind, number, force) => {
        asked = `${repo}:${kind}:${number}:force=${force}`;
        s.putItem(repo, number, ownPr(repo, number, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
      },
    }),
  });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(handler, `${RESOLVE}/7`);

  expect(asked).toBe("acme/busy:pr:7:force=true");
  expect(res.status).toBe(404);
  expect(agent.prompts).toHaveLength(0);
});

test("a resolve-conflicts run is refused when the click's read of the PR fails, so no cache is judged", async () => {
  const agent = fakeAgent([]);
  const { store: s, handler } = app({ agentRunner: agent, poller: fakePoller(["acme/busy"], { itemRefreshFails: true }) });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const res = await post(handler, `${RESOLVE}/7`);

  expect(res.status).toBe(503);
  expect(await res.text()).toContain("GitHub could not be read");
  expect(agent.prompts).toHaveLength(0);
  expect((await get(handler, `${RESOLVE}/7`)).status).toBe(404);
});

test("one Item runs both kinds at once, each with its own status", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  // Own, open and conflicting: both kinds qualify for this one PR.
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  const body = await post(handler, "/api/agent/pr-body/acme/busy/7");
  const resolve = await post(handler, `${RESOLVE}/7`);
  const bodyStatus = await get(handler, "/api/agent/pr-body/acme/busy/7");
  const resolveStatus = await get(handler, `${RESOLVE}/7`);

  expect(await body.json()).toEqual({ status: "running" });
  expect(await resolve.json()).toEqual({ status: "running" });
  expect(await bodyStatus.json()).toEqual({ status: "running" });
  expect(await resolveStatus.json()).toEqual({ status: "running" });
  expect(agent.prompts).toHaveLength(2);
  expect(agent.prompts[0]).toContain("/visual-pr");
  expect(agent.prompts[1]).toContain("git merge");
});

test("a page shows each kind's own finished run: its result, its denials and its resume command", async () => {
  // Each kind's run answers in its own words, so the page's two lines cannot be one run twice.
  const agent: AgentRunner = {
    run: (prompt, options) => {
      agentCwds.push(options.cwd);
      const body = prompt.includes("/visual-pr");
      return (async function* () {
        yield { type: "session-id", id: body ? "body-1" : "merge-1" } satisfies AgentEvent;
        yield { type: "result", text: body ? "Rewrote the body" : "Merged origin/main" } satisfies AgentEvent;
      })();
    },
  };
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await post(handler, `${RESOLVE}/7`);
  await settle();
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(page).toContain(`<span class="thread-run-status done" role="status">Rewrote the body</span>`);
  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main</span>`);
  expect(page).toContain("claude --resume body-1");
  expect(page).toContain("claude --resume merge-1");
});

test("DELETE dismisses a finished run, 404s one that never ran, and 409s one still going", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }, { type: "result", text: "Rewrote the body" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));
  s.putItem("acme/busy", 8, ownPr("acme/busy", 8));

  const never = await del(handler, "/api/agent/pr-body/acme/busy/8");
  const otherKind = await del(handler, `${RESOLVE}/7`);
  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();
  const foreign = await del(handler, "/api/agent/pr-body/acme/busy/7", { origin: "https://elsewhere.example" });
  const untracked = await del(handler, "/api/agent/pr-body/other/thing/7");
  const dismissed = await del(handler, "/api/agent/pr-body/acme/busy/7");
  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const status = await get(handler, "/api/agent/pr-body/acme/busy/7");

  expect([never.status, otherKind.status, untracked.status]).toEqual([404, 404, 404]);
  expect(foreign.status).toBe(403);
  expect(dismissed.status).toBe(204);
  expect(s.agentSessions()).toEqual([]);
  expect(page).not.toContain("Rewrote the body");
  expect(page).not.toContain("claude --resume s-1");
  expect(status.status).toBe(404);
});

test("DELETE refuses a run still going, and leaves it running", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, `${RESOLVE}/7`);
  const refused = await del(handler, `${RESOLVE}/7`);

  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("a resolve-conflicts run is still going for this pull request");
  expect(await (await get(handler, `${RESOLVE}/7`)).json()).toEqual({ status: "running" });
});

test("a finished run's turn outlives its command: a resolved PR keeps the record and offers no conflict run", async () => {
  const agent = fakeAgent([{ type: "session-id", id: "abc-789" }, { type: "result", text: "Merged origin/main: resolved src/a.ts" }]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, `${RESOLVE}/7`);
  await settle();
  // GitHub now says the PR merges: the conflict is gone, so the kind is no longer eligible.
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  // The command is gone from the composer, and the run it started is still readable.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body"]);
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main: resolved src/a.ts</span>`);
  expect(page).toContain("claude --resume abc-789");
  expect(page).toContain("data-agent-dismiss");
});

test("a finished conflict run says what it did, what it was refused, and how to resume it", async () => {
  const agent = fakeAgent([
    { type: "session-id", id: "abc-789" },
    { type: "denied", denial: { id: "t1", tool: "Bash", input: { command: "git push origin main" }, message: "auto mode blocked this" } },
    { type: "result", text: "Merged origin/main: resolved src/a.ts" },
  ]);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, `${RESOLVE}/7`);
  await settle();
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(page).toContain(`<span class="thread-run-status done" role="status">Merged origin/main: resolved src/a.ts</span>`);
  expect(page).toContain(`<ul class="thread-denials"><li><code>Bash</code> auto mode blocked this</li></ul>`);
  expect(page).toContain("claude --resume abc-789");
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
  // Still conflicting, so the command is still offered: the run can be asked for again.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body", "/resolve-conflicts"]);
});

test("a conflict run still going shows as a running turn, and the panel's dot says so", async () => {
  const agent = fakeAgent("in flight");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, `${RESOLVE}/7`);
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run running");
  expect(page).toContain(`<div class="thread-bubble">/resolve-conflicts</div>`);
  expect(page).toContain('aria-label="Agent Session running"');
});

test("a run that resolved the conflict keeps its result once GitHub says the PR merges", async () => {
  let refreshed = 0;
  const poller = fakePoller(["acme/busy"], {
    onRefreshItem: (repo, kind, number, _force) => {
      refreshed += 1;
      // The forced read before the run sees the conflict; the one after it sees the merge.
      if (refreshed > 1) s?.putItem(repo, number, ownPr(repo, number, { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: false } }));
    },
  });
  const agent = fakeAgent([{ type: "session-id", id: "s-1" }, { type: "result", text: "Merged origin/main" }]);
  const { store: s, handler } = app({ poller, agentRunner: agent });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, conflictedPr("acme/busy", 7));

  await post(handler, `${RESOLVE}/7`);
  await settle();
  await settle();
  const page = await (await get(handler, "/item/acme/busy/7")).text();

  expect(refreshed).toBeGreaterThan(1);
  expect(page).not.toContain("Conflicts with base");
  expect(page).toContain("Merged origin/main");
  // The conflict is gone, so its command is too; the run's own turn stays readable.
  expect(carried(page).map((one) => one.command)).toEqual(["/update-pr-body"]);
  expect(runOf(page, `${RESOLVE}/7`)).toContain("thread-run done");
});

/* ---------- Implement: the owner's manager, opened in a Rex terminal ---------- */

/** Where the Implement tests would open: a session label and a directory the route need not check. */
const WORK: Implementation = { label: "work_home", directory: "/Users/owner/work/home" };

/** An open issue of a tracked repository, as its own page carries it. */
const openIssue = (repo: string, number: number, extra: Partial<Item> = {}): ItemDetail =>
  detail(repo, number, { item: fullIssue(repo, number, extra) });

/** A rex whose every session and window is already there, so one call opens the window. */
const rexWithNoWindow = () =>
  fakeRex({
    "session.list": { sessions: [{ session_id: "session:1", label: "work_home" }] },
    "session.view": { windows: [] },
    "session.new_window": { window_id: "window:1", block_ids: ["block:1"] },
  });

test("an open issue carries Implement, with the route and the directory the manager opens in", async () => {
  const { store: s, handler } = app({ implementation: () => WORK });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const page = await (await get(handler, "/item/acme/app/7")).text();

  // The command the owner types, the route its POST goes to, and where the page knows it opens.
  expect(carried(page)).toEqual([{ command: "/implement", path: "/api/implement/acme/app/7", opens: "/Users/owner/work/home" }]);
  expect(page).toContain("<li><code>/implement</code></li>");
  expect(page).toContain("Ask anything, or type /implement.");
});

test("a POST opens the manager in Rex and answers the session it opened in", async () => {
  const rex = rexWithNoWindow();
  const { store: s, handler } = app({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const res = await post(handler, "/api/implement/acme/app/7");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ label: "work_home" });
  expect(rexPayload(rex.calls.at(-1))).toEqual({
    session_id: "session:1",
    window_label: "acme/app#7",
    layout: {
      block: {
        flavor: "com.superlogical.terminal.shell",
        options: {
          cwd: "/Users/owner/work/home",
          command: [
            "claude",
            "--model",
            "claude-opus-5-5",
            "--effort",
            "medium",
            "/manager Implement https://github.com/acme/app/issues/7",
          ],
        },
      },
    },
  });
});

test("Implement offers nothing for a pull request, a closed issue, or an issue with no directory", async () => {
  const rex = rexWithNoWindow();
  const { store: s, handler } = app({
    implementation: (repo) => (repo === "acme/app" ? WORK : null),
    rexRunner: rex.runner,
  });
  s.track("acme/app");
  s.track("acme/closed");
  s.putItem("acme/app", 7, ownPr("acme/app", 7));
  s.putItem("acme/app", 8, openIssue("acme/app", 8, { state: "CLOSED" }));
  s.putItem("acme/closed", 9, openIssue("acme/closed", 9));

  const page = await (await get(handler, "/item/acme/app/7")).text();
  const closedPage = await (await get(handler, "/item/acme/app/8")).text();
  const noDirectoryPage = await (await get(handler, "/item/acme/closed/9")).text();
  const aPr = await post(handler, "/api/implement/acme/app/7");
  const closed = await post(handler, "/api/implement/acme/app/8");
  const noDirectory = await post(handler, "/api/implement/acme/closed/9");

  expect(page).not.toContain(`data-thread-command="/implement"`);
  expect(closedPage).not.toContain(`data-thread-command="/implement"`);
  expect(noDirectoryPage).not.toContain(`data-thread-command="/implement"`);
  expect([aPr.status, closed.status, noDirectory.status]).toEqual([404, 404, 404]);
  expect(rex.calls).toEqual([]);
});

test("the Implement route refuses an untracked repository, another origin and any method but POST", async () => {
  const rex = rexWithNoWindow();
  const { store: s, handler } = app({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const untracked = await post(handler, "/api/implement/other/thing/7");
  const foreign = await post(handler, "/api/implement/acme/app/7", { origin: "https://elsewhere.example" });
  const read = await get(handler, "/api/implement/acme/app/7");

  expect([untracked.status, foreign.status, read.status]).toEqual([404, 403, 405]);
  expect(rex.calls).toEqual([]);
});

test("a rex that refuses the call says so, and the click opens nothing", async () => {
  const rex = fakeRex({});
  const { store: s, handler } = app({ implementation: () => WORK, rexRunner: rex.runner });
  s.track("acme/app");
  s.putItem("acme/app", 7, openIssue("acme/app", 7));

  const res = await post(handler, "/api/implement/acme/app/7");

  expect(res.status).toBe(502);
  expect(await res.text()).toContain("unexpected call: api call session.list");
});

/* ---------- Threads: the owner asks one Item's questions, the agent answers ---------- */

/** A runner that reports a session and then its one answer: what a Thread turn stores. */
interface ThreadAgent extends AgentRunner {
  prompts: string[];
  /** The session each prompt was told to continue; null for the one that started it. */
  resumes: Array<string | null>;
}

/** What one run of a Thread runner's script yields, given the prompt and what the host handed it. */
type Script = (prompt: string, options: AgentRunOptions) => AsyncIterable<AgentEvent>;

/** The one question a Thread's run puts to the owner. */
const fruits: AgentQuestion[] = [
  {
    question: "Which fruit?",
    header: "Fruit",
    multiSelect: false,
    // One option the tool explains, so the panel has to show the explanation too.
    options: [{ label: "banana" }, { label: "cherry", description: "the sour one" }],
  },
];

const threadAgent = (script: Script): ThreadAgent => {
  const prompts: string[] = [];
  const resumes: Array<string | null> = [];
  return {
    prompts,
    resumes,
    run: (prompt, options) => {
      prompts.push(prompt);
      resumes.push(options.resume ?? null);
      agentCwds.push(options.cwd);
      return script(prompt, options);
    },
  };
};

/** A runner that answers with `text`, after the session it either starts or continues. */
const answeringAgent = (text: string): ThreadAgent =>
  threadAgent(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield { type: "result", text };
  });

/** A runner that asks, then answers with what came back: the question round trip through the route. */
const askingAgent = (): ThreadAgent =>
  threadAgent(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.ask === undefined) throw new Error("this run was given no one to ask");
    const answers = await options.ask(fruits);
    yield { type: "result", text: `You chose ${Object.values(answers).join(", ")}.` };
  });

/** A runner that never ends, as one still answering does not. */
const busyAgent = (): ThreadAgent =>
  threadAgent(async function* () {
    await new Promise<void>(() => {});
  });

/** Writes a body as the panel does, from the app's own origin unless the test says otherwise. */
const postJson = (
  handler: ReturnType<typeof app>["handler"],
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  handler(
    new Request(`${HERE}${path}`, {
      method: "POST",
      headers: { origin: HERE, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

const threadOf = async (handler: ReturnType<typeof app>["handler"]): Promise<Thread> =>
  (await (await get(handler, "/api/thread/acme/app/5")).json()) as Thread;

/** Polls the Thread's route until it is in `state`, as the panel does; a turn is never slept on. */
const threadState = async (handler: ReturnType<typeof app>["handler"], state: ThreadState): Promise<Thread> => {
  for (let i = 0; i < 100; i++) {
    const thread = await threadOf(handler);
    if (thread.state === state) return thread;
    await settle();
  }
  throw new Error(`the Thread never became ${state}: it is ${(await threadOf(handler)).state}`);
};

test("a GET on a tracked Item with no Thread answers an empty one", async () => {
  const { store: s, handler } = app();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await get(handler, "/api/thread/acme/app/5");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    repo: "acme/app",
    number: 5,
    state: "idle",
    sessionId: null,
    messages: [],
    handoff: null,
    question: null,
    denials: [],
    error: null,
  });
});

test("a posted message starts a turn whose reply the Thread keeps, under the Item's prompt", async () => {
  const agent = answeringAgent("It adds a widget.");
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await postJson(handler, "/api/thread/acme/app/5/messages", { text: "What does it add?" });

  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: "running" });
  const thread = await threadState(handler, "idle");
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds a widget."]);
  expect(thread.sessionId).toBe("sdk-thread");
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain("acme/app#5");
  expect(agent.prompts[0]).toContain("a pull request: Add the widget");
});

test("a message posted while the agent is answering answers 409, and the Thread says so", async () => {
  const { store: s, handler } = app({ agentRunner: busyAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await postJson(handler, "/api/thread/acme/app/5/messages", { text: "First?" })).status).toBe(202);
  const second = await postJson(handler, "/api/thread/acme/app/5/messages", { text: "Second?" });

  expect(second.status).toBe(409);
  expect(await second.text()).toContain("the agent is answering");
  expect((await threadOf(handler)).state).toBe("running");
  expect((await threadOf(handler)).messages.map((message) => message.text)).toEqual(["First?"]);
});

test("the agent's question reaches the route, and the owner's answer carries the run on", async () => {
  const { store: s, handler } = app({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await postJson(handler, "/api/thread/acme/app/5/messages", { text: "Which fruit?" })).status).toBe(202);
  const waiting = await threadState(handler, "waiting");
  expect(waiting.question).toEqual(fruits);
  expect(waiting.messages.map((message) => message.text)).toEqual(["Which fruit?"]);

  // While the question is open another message would queue behind it.
  const refused = await postJson(handler, "/api/thread/acme/app/5/messages", { text: "Another?" });
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("answer it");

  const answered = await postJson(handler, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "banana" } });
  expect(answered.status).toBe(202);
  const done = await threadState(handler, "idle");
  expect(done.question).toBeNull();
  expect(done.messages.map((message) => message.text)).toEqual(["Which fruit?", "You chose banana."]);

  // The question is answered once: nothing is open for a second answer.
  const again = await postJson(handler, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "cherry" } });
  expect(again.status).toBe(409);
});

test("a Thread route refuses an untracked repository, an unknown Item, a cross-origin write and a bad body", async () => {
  const { store: s, handler } = app({ agentRunner: answeringAgent("unused") });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await get(handler, "/api/thread/acme/other/5")).status).toBe(404);
  expect((await get(handler, "/api/thread/acme/app/not-a-number")).status).toBe(404);
  expect((await postJson(handler, "/api/thread/acme/app/9/messages", { text: "hi" })).status).toBe(404);
  expect((await get(handler, "/api/thread/acme/app/5/messages")).status).toBe(405);
  expect(
    (await postJson(handler, "/api/thread/acme/app/5/messages", { text: "hi" }, { origin: "http://evil.example" })).status,
  ).toBe(403);
  expect((await postJson(handler, "/api/thread/acme/app/5/messages", { text: "   " })).status).toBe(400);
  expect((await postJson(handler, "/api/thread/acme/app/5/messages", {})).status).toBe(400);
  expect((await postJson(handler, "/api/thread/acme/app/5/answer", { answers: "banana" })).status).toBe(400);
  expect((await postJson(handler, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "" } })).status).toBe(400);
  expect((await postJson(handler, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "   " } })).status).toBe(400);
  expect((await postJson(handler, "/api/thread/acme/app/5/answer", { answers: { "Which fruit?": "banana" } })).status).toBe(409);
});

test("the Agent Panel route answers the button and the panel a load of the Item renders", async () => {
  const { store: s, handler } = app();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const res = await get(handler, "/api/agent-panel/acme/app/5");
  const parts = (await res.json()) as { button: string; panel: string };

  expect(res.status).toBe(200);
  // The title line's copy of the Agent button, and the panel with its own copy in the head.
  expect(parts.button).toContain(`class="thread-agent-button" data-thread-toggle`);
  expect(parts.panel).toContain(`<aside class="agent-panel" id="agent-panel"`);
  // The panel carries the route it is read again from, so the browser never builds one.
  expect(parts.panel).toContain(`data-thread-swap="/api/agent-panel/acme/app/5"`);
  // What the route sends is what a load renders, so a swap cannot drift from a reload.
  const page = await (await get(handler, "/item/acme/app/5")).text();
  expect(page).toContain(parts.button);
  expect(page).toContain(parts.panel);
});

test("the Agent Panel route refuses an untracked repository and an Item the store does not hold", async () => {
  const { store: s, handler } = app();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect((await get(handler, "/api/agent-panel/acme/other/5")).status).toBe(404);
  expect((await get(handler, "/api/agent-panel/acme/app/9")).status).toBe(404);
});

/* ---------- The Agent Panel: the Item's Thread, on the page ---------- */

/** A run the Agent was refused an action in, and then stopped: what a Thread reports after it. */
const refusedAgent = (): ThreadAgent =>
  threadAgent(async function* () {
    yield { type: "session-id", id: "sdk-thread" };
    yield {
      type: "denied",
      denial: { id: "t1", tool: "Bash", input: { command: "git push origin main" }, message: "auto mode blocked this" },
    };
    yield { type: "error", message: "the run stopped after a refused action" };
  });

/**
 * A runner that answers the Thread's first question, then writes the Handoff document it is given
 * as the owner's `/handoff` skill does, or nothing at all.
 */
const handoffAgent = (document: string | null): ThreadAgent =>
  threadAgent(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.resume === undefined) {
      yield { type: "result", text: "It adds one widget." };
      return;
    }
    if (document !== null) yield { type: "wrote", path: document };
    yield { type: "result", text: "I wrote the handoff." };
  });

/** A runner whose Handoff never ends, as one still writing the document does not. */
const busyHandoffAgent = (): ThreadAgent =>
  threadAgent(async function* (_prompt, options) {
    yield { type: "session-id", id: "sdk-thread" };
    if (options.resume === undefined) {
      yield { type: "result", text: "It adds one widget." };
      return;
    }
    await new Promise<void>(() => {});
  });

/** Starts a Handoff the way the panel does, and answers what the route said. */
const handoffThread = async (handler: ReturnType<typeof app>["handler"]): Promise<number> =>
  (await postJson(handler, "/api/thread/acme/app/5/handoff", {})).status;

/** Starts a Thread's turn the way the composer does, and answers what the route said. */
const askThread = async (handler: ReturnType<typeof app>["handler"], text: string): Promise<number> =>
  (await postJson(handler, "/api/thread/acme/app/5/messages", { text })).status;

/** One rule's declarations, as the stylesheet writes them. */
const styleRule = (selector: string): string => {
  const start = STYLES.indexOf(`\n${selector} {`);
  return STYLES.slice(start, STYLES.indexOf("}", start));
};

test("an Item with no message shows its Thread folded, named, and the commands it offers", async () => {
  const { store: s, handler } = app();
  s.track("acme/app");
  s.putItem("acme/app", 5, ownPr("acme/app", 5));

  const page = await (await get(handler, "/item/acme/app/5")).text();
  const empty = page.slice(page.indexOf(`class="thread-empty"`), page.indexOf(`class="thread-composer"`));

  // The page starts folded around a Thread with nothing in it, and says where its routes are.
  expect(page).toContain(`<div id="item-page" data-thread-folded>`);
  expect(page).toContain(`data-thread="acme/app#5"`);
  expect(page).toContain(`data-thread-poll="/api/thread/acme/app/5"`);
  expect(page).toContain(`data-thread-state="idle"`);
  expect(page).toContain(`data-thread-start="folded"`);
  // The prompt box takes the owner's own words, so no browser suggestion list covers it, as none
  // covers Search.
  expect(page).toContain(`<textarea class="thread-input" data-thread-input rows="1" autocomplete="off"`);
  // The button is rendered twice — the title line's copy and the panel's header — and no more.
  expect(page.match(/data-thread-toggle/g)).toHaveLength(2);
  // An idle Thread wears no dot.
  expect(page).not.toContain(`class="thread-dot`);
  // The empty state: what the Thread is about, and the commands its Item offers.
  expect(empty).toContain("<p>Thread about acme/app#5.</p>");
  expect(empty).toContain("<p>Ask anything or use a command:</p>");
  expect(empty).toContain("<li><code>/update-pr-body</code></li>");
  expect(empty).not.toContain("/handoff"); // no message yet, so no session to hand over
});

test("an open Thread shows the owner's words tinted and the agent's reply as Markdown", async () => {
  const answer = "It adds **one** widget:\n\n- the `W` class\n- a test\n\n<script>alert(1)</script> [a link](javascript:alert(1))";
  const { store: s, handler } = app({ agentRunner: answeringAgent(answer) });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(handler, "What does it add?")).toBe(202);
  await threadState(handler, "idle");
  const page = await (await get(handler, "/item/acme/app/5")).text();

  // A Thread with a message opens: folded it would hide the conversation the owner came for.
  expect(page).toContain(`<div id="item-page">`);
  expect(page).not.toContain(`<div id="item-page" data-thread-folded>`);
  expect(page).toContain(`data-thread-start="open"`);
  expect(page).toContain(`<li class="thread-turn thread-owner"><div class="thread-who">You <span class="muted">`);
  expect(page).toContain(`<div class="thread-bubble">What does it add?</div>`);
  expect(page).toContain(`<li class="thread-turn thread-agent"><div class="thread-who">Agent <span class="muted">`);
  // A turn's time is the server clock's, 24-hour, and the instant it came from is marked up as one.
  expect(page).toMatch(`<div class="thread-who">You <span class="muted"><time datetime="2026-12-01T00:00:00.000Z">`);
  expect(page).toMatch(`<div class="thread-who">Agent <span class="muted"><time datetime="2026-12-01T00:00:00.000Z">`);
  expect(page).toMatch(/<div class="thread-who">Agent <span class="muted"><time[^>]*>\d{2}:\d{2}<\/time><\/span><\/div>/);
  expect(page).toContain(`<div class="thread-bubble md"><p>It adds <strong>one</strong> widget:</p>`);
  expect(page).toContain("<ul><li>the <code>W</code> class</li><li>a test</li></ul>");
  // The run's own text is text: a tag it wrote and a `javascript:` link arrive as characters.
  expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt; [a link](javascript:alert(1))");
  expect(page).not.toContain("<script>alert");
  expect(page).not.toContain(`href="javascript:`);
  // With a message in it the Thread's note still names the commands the Item offers: its PR body,
  // and the Handoff its session now makes possible.
  expect(page).toContain("Ask anything, or type /update-pr-body, /handoff.");
  // The run has a session, so the command that resumes it is there while the Thread is idle too.
  expect(page).toContain(`<code>claude --resume sdk-thread</code>`);
  expect(page).toContain(`data-thread-copy="claude --resume sdk-thread"`);
});

test("the conversation reads in time order: a message, then a run's turn, then the next message", async () => {
  const { store: s, handler, clock } = app({ agentRunner: answeringAgent("It adds one widget.") });
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  // The owner asks, then sends a command a minute later, then asks again after the run.
  expect((await postJson(handler, "/api/thread/acme/busy/7/messages", { text: "First question" })).status).toBe(202);
  await settle();
  clock.advance(60_000);
  await post(handler, "/api/agent/pr-body/acme/busy/7");
  await settle();
  clock.advance(60_000);
  expect((await postJson(handler, "/api/thread/acme/busy/7/messages", { text: "Second question" })).status).toBe(202);
  await settle();

  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const first = page.indexOf(`<div class="thread-bubble">First question</div>`);
  const run = page.indexOf(`data-agent-session="/api/agent/pr-body/acme/busy/7"`);
  const second = page.indexOf(`<div class="thread-bubble">Second question</div>`);

  // One list holds both kinds of turn, and each sits where its own moment puts it.
  expect(first).toBeGreaterThan(-1);
  expect(run).toBeGreaterThan(first);
  expect(second).toBeGreaterThan(run);
  // The session's own turn: the owner's command, then what the run did.
  const turn = page.slice(run, page.indexOf("</li>", run));
  expect(turn).toContain(`<div class="thread-bubble">/update-pr-body</div>`);
  expect(turn).toContain(`<span class="thread-run-status done" role="status">It adds one widget.</span>`);
});

test("a waiting Thread asks its question on the page and answers it there", async () => {
  const { store: s, handler } = app({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(handler, "Which fruit?")).toBe(202);
  await threadState(handler, "waiting");
  const page = await (await get(handler, "/item/acme/app/5")).text();

  expect(page).toContain(`data-thread-state="waiting"`);
  expect(page).toContain(`<span class="thread-dot waiting"`);
  expect(page).toContain(`<div class="thread-question"><p class="thread-ask-header">Fruit</p><p>Which fruit?</p>`);
  // One button per option, carrying the question it answers and the label it answers with.
  expect(page).toContain(
    `<button type="button" class="thread-option" data-thread-answer="Which fruit?" data-thread-label="banana"><span>banana</span></button>`,
  );
  // An option the tool explains carries the explanation under its label, in a line of its own.
  expect(page).toContain(
    `data-thread-label="cherry"><span>cherry</span><span class="thread-option-note">the sour one</span></button>`,
  );
  // The box is closed while the question owns the turn, and the note says where the answer goes.
  expect(page).toContain(`<textarea class="thread-input" data-thread-input rows="1" disabled`);
  expect(page).toContain("Answer the question above.");
  // Waiting on a question, the session it is in is still one the owner can resume.
  expect(page).toContain(`data-thread-copy="claude --resume sdk-thread"`);
});

test("a running Thread says so on the button, and its composer waits", async () => {
  const { store: s, handler } = app({ agentRunner: busyAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(handler, "What does it add?")).toBe(202);
  const page = await (await get(handler, "/item/acme/app/5")).text();

  expect(page).toContain(`data-thread-state="running"`);
  expect(page).toContain(`<span class="thread-dot running"`);
  expect(page).toContain(`<textarea class="thread-input" data-thread-input rows="1" disabled`);
  expect(page).toContain("The agent is answering. Ask again when it is done.");
});

test("a failed Thread reports its error, what it was refused, and the command that resumes it", async () => {
  const { store: s, handler } = app({ agentRunner: refusedAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  expect(await askThread(handler, "Push it for me?")).toBe(202);
  await threadState(handler, "failed");
  const page = await (await get(handler, "/item/acme/app/5")).text();

  expect(page).toContain(`data-thread-state="failed"`);
  expect(page).toContain(`<span class="thread-dot failed"`);
  expect(page).toContain(`<p class="thread-error">the run stopped after a refused action</p>`);
  // A refusal is a report, never an approval: the tool and the words the Agent read.
  expect(page).toContain("Blocked, reported after the fact");
  expect(page).toContain(`<ul class="thread-denials"><li><code>Bash</code> auto mode blocked this</li></ul>`);
  expect(page).toContain(`<code>claude --resume sdk-thread</code>`);
  expect(page).toContain(`data-thread-copy="claude --resume sdk-thread"`);
  // A stopped run leaves the box open: the owner's next message continues the Thread.
  expect(page).not.toContain(`data-thread-input rows="1" disabled`);
  expect(page).toContain("The run stopped. Ask again, or resume the Agent Session in the terminal.");
});

test("a Handoff turn continues the Thread's session and shows the document and the command that resumes it", async () => {
  const document = join(tmpdir(), "handoff-forge-view.md");
  const agent = handoffAgent(document);
  const { store: s, handler } = app({ agentRunner: agent });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  expect(await askThread(handler, "What does it add?")).toBe(202);
  await threadState(handler, "idle");
  expect(await handoffThread(handler)).toBe(202);
  const thread = await threadState(handler, "idle");

  // The owner's own skill, on the session the Thread already had, and the document it left.
  expect(agent.prompts[1]).toBe("/handoff Continue the work on acme/app#5.");
  expect(agent.resumes).toEqual([null, "sdk-thread"]);
  expect(thread.handoff).toEqual({ state: "done", path: document, error: null, at: EPOCH });
  expect(thread.messages.map((message) => message.text)).toEqual(["What does it add?", "It adds one widget."]);

  const page = await (await get(handler, "/item/acme/app/5")).text();
  const turn = page.slice(page.indexOf("data-thread-handoff"), page.indexOf("</li>", page.indexOf("data-thread-handoff")));
  // The owner's command is their bubble, and under it one line: the document, copyable, and the
  // copyable command that continues the session in a terminal.
  expect(turn).toContain(`<div class="thread-bubble">/handoff</div>`);
  expect(turn).toContain(`<span class="thread-run-status done" role="status">Handoff written.</span>`);
  expect(turn).toContain(`<code>${document}</code>`);
  expect(turn).toContain(`data-thread-copy="${document}"`);
  expect(turn).toContain(`<code>claude --resume sdk-thread</code>`);
  expect(turn).toContain(`data-thread-copy="claude --resume sdk-thread"`);
});

test("a Handoff still running says so, and a Handoff that wrote no document says that", async () => {
  const { store: s, handler } = app({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));
  expect(await askThread(handler, "What does it add?")).toBe(202);
  await threadState(handler, "idle");
  expect(await handoffThread(handler)).toBe(202);

  const running = await (await get(handler, "/item/acme/app/5")).text();
  expect(running).toContain(`data-thread-handoff`);
  expect(running).toContain(`<span class="thread-run-status running" role="status">running…</span>`);
  // A Handoff still running has nothing to resume yet, so it offers no command to continue it.
  const runningTurn = running.slice(running.indexOf("data-thread-handoff"), running.indexOf("</li>", running.indexOf("data-thread-handoff")));
  expect(runningTurn).not.toContain("claude --resume");

  const { store: wroteNothing, handler: none } = app({ agentRunner: handoffAgent(null) });
  wroteNothing.track("acme/app");
  wroteNothing.putItem("acme/app", 5, detail("acme/app", 5));
  expect(await askThread(none, "What does it add?")).toBe(202);
  await threadState(none, "idle");
  expect(await handoffThread(none)).toBe(202);
  await threadState(none, "idle");

  const failed = await (await get(none, "/item/acme/app/5")).text();
  expect(failed).toContain(
    `<span class="thread-run-status failed" role="status">the run wrote no document</span>`,
  );
  // A failed Handoff is over: the session it ran in is one the owner can continue in a terminal.
  const failedTurn = failed.slice(failed.indexOf("data-thread-handoff"), failed.indexOf("</li>", failed.indexOf("data-thread-handoff")));
  expect(failedTurn).toContain(`<code>claude --resume sdk-thread</code>`);
});

test("the Handoff route refuses a Thread with no session, and one that is running or waiting", async () => {
  const { store: s, handler } = app({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  // Nothing to hand over before the Thread's first answer.
  const fresh = await postJson(handler, "/api/thread/acme/app/5/handoff", {});
  expect(fresh.status).toBe(409);
  expect(await fresh.text()).toContain("no session to hand over");

  expect(await askThread(handler, "What does it add?")).toBe(202);
  await threadState(handler, "idle");
  expect(await handoffThread(handler)).toBe(202);
  const again = await postJson(handler, "/api/thread/acme/app/5/handoff", {});
  expect(again.status).toBe(409);
  expect(await again.text()).toContain("the agent is answering");

  // The route's other refusals: another origin, an untracked repository, GET. An Item nobody asked
  // about has an empty Thread, so it has the same no session to hand over as any other.
  expect(
    (await postJson(handler, "/api/thread/acme/app/5/handoff", {}, { origin: "http://evil.example" })).status,
  ).toBe(403);
  expect((await postJson(handler, "/api/thread/acme/other/5/handoff", {})).status).toBe(404);
  expect((await postJson(handler, "/api/thread/acme/app/9/handoff", {})).status).toBe(409);
  expect((await get(handler, "/api/thread/acme/app/5/handoff")).status).toBe(405);
});

test("the Handoff route waits while the agent's question is open", async () => {
  const { store: s, handler } = app({ agentRunner: askingAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));
  expect(await askThread(handler, "Which fruit?")).toBe(202);
  await threadState(handler, "waiting");

  const refused = await postJson(handler, "/api/thread/acme/app/5/handoff", {});
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("answer it before asking another");
});

test("/handoff is offered once the Thread has a session to hand over, and not before", async () => {
  const { store: s, handler } = app({ agentRunner: busyHandoffAgent() });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5, { viewerDidAuthor: false }));

  // No session yet: the page carries the Item's own commands and names no Handoff.
  const fresh = await (await get(handler, "/item/acme/app/5")).text();
  expect(carried(fresh).map((one) => one.command)).toEqual([]);

  expect(await askThread(handler, "What does it add?")).toBe(202);
  await threadState(handler, "idle");
  const offered = await (await get(handler, "/item/acme/app/5")).text();
  expect(carried(offered)).toContainEqual({ command: "/handoff", path: "/api/thread/acme/app/5/handoff" });
  expect(offered).toContain("Ask anything, or type /handoff.");

  // A Handoff already going is not offered again while it runs.
  expect(await handoffThread(handler)).toBe(202);
  const running = await (await get(handler, "/item/acme/app/5")).text();
  expect(carried(running)).toEqual([]);
});

test("the command list is the Item's own, and an Item that offers none says so", async () => {
  const { store: s, handler } = app({ implementation: () => WORK });
  s.track("acme/app");
  s.putItem("acme/app", 1, conflictedPr("acme/app", 1));
  s.putItem("acme/app", 2, openIssue("acme/app", 2));
  s.track("acme/other");
  s.putItem("acme/other", 3, detail("acme/other", 3, { viewerDidAuthor: false }));

  /** The commands one page lists, in the order it lists them. */
  const commandsOf = (page: string): string[] =>
    [...page.slice(page.indexOf(`class="thread-empty"`), page.indexOf(`class="thread-composer"`)).matchAll(/<li><code>(\/[\w-]+)<\/code><\/li>/g)].map(
      (match) => match[1] ?? "",
    );
  const conflicting = commandsOf(await (await get(handler, "/item/acme/app/1")).text());
  const issue = commandsOf(await (await get(handler, "/item/acme/app/2")).text());
  const foreign = await (await get(handler, "/item/acme/other/3")).text();

  // The owner's PR: its body, and the conflicts it has.
  expect(conflicting).toEqual(["/update-pr-body", "/resolve-conflicts"]);
  // An open issue with a directory to open: Implement, and nothing a PR alone offers.
  expect(issue).toEqual(["/implement"]);
  // A PR that is neither the owner's nor conflicting offers no command, and says what is left.
  expect(commandsOf(foreign)).toEqual([]);
  expect(foreign).toContain("<p>Ask anything about this Item.</p>");
});

test("prose is 16px on a 1.5 line, the line height the coding standards name", () => {
  // CODING_STANDARDS.md, "Web layer": "Prose stays at 16px with 1.5 line height."
  expect(styleRule("body")).toContain("font: 16px/1.5 var(--sans)");
});

test("the panel is a viewport-tall column whose header heads it with the Agent button", () => {
  // The width is a page constant, defined where nothing has to match for it to exist: a fixed box
  // whose width falls back to `auto` shrink-to-fits, and the reply's one long code line then sizes
  // the panel to itself and pushes its left side off the window.
  expect(styleRule(":root")).toContain("--agent-panel: 380px");
  expect(STYLES).not.toContain("body:has(#agent-panel)");
  expect(styleRule("body:has(#item-page:not([data-thread-folded])) main.shell")).toContain(
    "margin-right: var(--agent-panel)",
  );
  // ...and only where the column keeps a readable width: narrower than that, the panel lies over
  // the page and takes nothing from it.
  expect(STYLES).toContain("@media (min-width: 1100px) {\nbody:has(#item-page:not([data-thread-folded])) main.shell");
  // A column of its own at the page's right edge, as tall as the viewport, never scrolled itself.
  expect(styleRule("#agent-panel")).toContain("position: fixed");
  expect(styleRule("#agent-panel")).toContain("top: 0");
  expect(styleRule("#agent-panel")).toContain("right: 0");
  expect(styleRule("#agent-panel")).toContain("height: 100dvh");
  expect(styleRule("#agent-panel")).toContain("width: var(--agent-panel)");
  // Only the conversation scrolls; the head and the composer stay where they are. An unbroken
  // string wraps inside it, so no message gets a scrollbar of its own.
  expect(styleRule("#agent-panel .thread-body")).toContain("overflow-y: auto");
  expect(styleRule("#agent-panel .thread-body")).toContain("overflow-wrap: anywhere");
  // Long inline code wraps; a fenced block keeps its line unwrapped, so a command stays copyable,
  // and scrolls inside the reply — the one inner scroll the conversation allows.
  expect(styleRule(".md pre")).toContain("overflow: auto");
  // The Agent Panel is 380px wide, so a fenced line there wraps instead of scrolling sideways
  // inside the reply: the conversation stays the one thing in the panel that scrolls.
  expect(styleRule("#agent-panel .md pre")).toContain("white-space: pre-wrap");
  expect(styleRule("#agent-panel .md pre")).toContain("overflow-wrap: anywhere");
  expect(styleRule("#agent-panel .thread-composer")).toContain("flex: none");
  // Open, the button heads the panel at its left end, where the conversation and the composer
  // begin; folded, the title line's copy keeps the right end of that row.
  expect(styleRule("#agent-panel .thread-head")).toContain("justify-content: flex-start");
  expect(styleRule("#agent-panel .thread-head")).not.toContain("100vw");
  // A space of air between the button and the divider, below the button and not around it.
  expect(styleRule("#agent-panel .thread-head")).toContain("padding: var(--space-4) 0 calc(var(--space-1) + var(--space-4))");
  // The empty Thread is dim, and centred both ways in the conversation area.
  expect(styleRule("#agent-panel .thread-empty")).toContain("justify-content: center");
  expect(styleRule("#agent-panel .thread-empty")).toContain("align-items: center");
  expect(styleRule("#agent-panel .thread-empty")).toContain("color: var(--muted)");
  // The composer: one prompt box, the send button inside it, the note under it.
  expect(styleRule("#agent-panel .thread-prompt")).toContain("border-radius: 6px");
  // The face leaves more room under a line than over its ink, so the line's padding is heavier
  // above: a one-line placeholder or text sits on the box's middle, and a taller box still grows.
  expect(styleRule("#agent-panel .thread-input")).toContain("padding: 3.5px 0 1.5px");
  expect(styleRule("#agent-panel .thread-input:focus")).toContain("outline: none");
  expect(styleRule("#agent-panel .thread-prompt:focus-within")).toContain("border-color: var(--muted)");
  expect(styleRule("#agent-panel .thread-send")).toContain("border-radius: 6px");
  // The dot the button wears while the Thread is not idle.
  expect(styleRule(".thread-dot.running")).toContain("animation: copilot-pending");
  expect(styleRule(".thread-dot.failed")).toContain("background: var(--closing)");
});
