import { afterEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeRunner, settle, yields } from "../agent/fake-runner.ts";
import type { AgentRunner } from "../agent/index.ts";
import { EPOCH, fakeClock } from "../fake-clock.ts";
import { RateLimited, fetchItem } from "../github/index.ts";
import type { BranchUpdateResult, Commit, CopilotRequestResult, FullItem, GhRunner, Item, ItemDetail, Link, ListedPR, RepoItems, Review } from "../github/index.ts";
import { fakeRex } from "../implement/fake-rex.ts";
import type { Poller, PollerStatus } from "../poller/index.ts";
import { openStore, type Store } from "../store/index.ts";
import { tokenisedLines } from "../diff-ink.ts";
import { createAgentPanel } from "./agent-panel.ts";
import { avatar } from "./avatar.ts";
import { tokenStyles } from "./code.ts";
import { ISSUE_CLOSED_ICON, ISSUE_ICON, MERGED_ICON, PR_CLOSED_ICON, PR_DRAFT_ICON, PR_ICON } from "./icons.ts";
import { ITEM_PARTS } from "./item.ts";
import { createHandler, gzipped } from "./server.ts";
import { STYLES, THEME_COLOR } from "./styles.ts";

let store: Store | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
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
    onRefresh?: (repo: string) => void | Promise<void>;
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
      // The real poller's cycle is not over until its write is, so the fake waits for one too.
      await options.onRefresh?.(repo);
    },
    refreshMissing: () => {},
    refreshItem: async (repo, kind, number, refresh) => {
      options.onRefreshItem?.(repo, kind, number, refresh?.force === true);
      if (options.itemRefreshThrows === true) throw new Error("poller boom");
      return options.itemRefreshFails !== true;
    },
    status,
  };
};

/** The Track check's gh: it answers with the repository it was asked about, and keeps the asks. */
const checking = (status = 200, spelling: (repo: string) => string = (repo) => repo) => {
  const asked: string[] = [];
  const runner: GhRunner = async (args) => {
    const repo = (args.at(-1) ?? "").replace(/^repos\//, "");
    asked.push(repo);
    const body = status === 200 ? JSON.stringify({ full_name: spelling(repo) }) : JSON.stringify({ message: "Not Found" });
    return { status, body, stderr: "", headers: {} };
  };
  return { runner, asked };
};

/** No test here tracks by accident: a repository asked about is a repository GitHub knows. */
const defaultGithub: GhRunner = checking().runner;

const app = (
  options: {
    review?: boolean;
    poller?: FakePoller;
    assets?: Map<string, string>;
    copilotReview?: (repo: string, number: number) => Promise<CopilotRequestResult>;
    updateBranch?: (repo: string, number: number) => Promise<BranchUpdateResult>;
    /** The gh the Track check runs through; by default it knows every repository as written. */
    githubRunner?: GhRunner;
    /** The Agent Runs' SDK; by default a run is refused, as no test here asks for one. */
    agentRunner?: AgentRunner;
    /** The owner's GitHub login for the sidebar; by default it is already known. */
    login?: () => string | null;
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
    login: options.login ?? (() => "owner"),
    copilotReview: options.copilotReview ?? (async () => ({ status: "requested" })),
    updateBranch: options.updateBranch ?? (async () => ({ status: "updated" })),
    githubRunner: options.githubRunner ?? defaultGithub,
    // The Agent Panel's own tests drive it directly; here a run is refused, as no test here asks.
    agentRunner: options.agentRunner ?? fakeRunner(yields([])),
    implementation: () => null,
    rexRunner: fakeRex({}).runner,
  });
  return { store, handler, clock };
};

/**
 * The Agent SDK modules Bun's registry holds. Parsing the SDK costs ~1.5 s, so the first run that
 * needs it loads it and nothing a launch does does (first-seconds lag research, S2): the registry is
 * where "loaded" is observable without starting a real run. A file's own SDK mock leaves an entry
 * here too, so a test compares the registries around what it does rather than expecting an empty one.
 */
const sdkModules = (): string[] =>
  Object.keys(require.cache).filter((file) => file.includes("@anthropic-ai/claude-agent-sdk"));

test("building the website handler loads no Agent SDK module", () => {
  const before = sdkModules();
  app();
  expect(sdkModules()).toEqual(before);
});

const get = (handler: ReturnType<typeof app>["handler"], path: string) => handler(new Request(`http://local${path}`));

/** A request as a browser that takes gzip sends it. */
const asking = (path: string): Request => new Request(`http://local${path}`, { headers: { "accept-encoding": "gzip, deflate, br" } });

/** A gzipped body as the text it carries. */
const unzipped = (body: ArrayBuffer): string => new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(body)));

/** The marker a page's own GitHub link carries: the chord's handle, the tooltip and the key hint. */
const MARKED = `data-gh-link title="Copy GitHub link (⌘⇧Y)" aria-keyshortcuts="Meta+Shift+Y Control+Shift+Y"`;

/** The streamed sections a page sent, as the browser runs them: name and payload. */
const sections = (html: string): Array<{ name: string; payload: { id?: string; html?: string; message?: string; repo?: string; tab?: string; list?: string; part?: string } }> =>
  [...html.matchAll(/<script>__section\("(\w+)",([\s\S]*?)\)<\/script>/g)].map((match) => ({
    name: match[1]!,
    payload: JSON.parse(match[2]!) as { id?: string; html?: string; message?: string; repo?: string; tab?: string; list?: string; part?: string },
  }));

/** The page as the browser ends up with it: the shell, then every section's markup in its place. */
const settled = (html: string): string => sections(html).reduce((page, section) => page + (section.payload.html ?? ""), html);

/** The markup one part of an Item page streamed: the section a slot of that name carries. */
const itemPart = (html: string, part: string): string =>
  sections(html).find((section) => section.name === "item" && section.payload.part === part)?.payload.html ?? "";

/** The document itself: the bytes before the first streamed section. */
const documentOf = (html: string): string => html.split("<script>__section(")[0] ?? "";

/** One list a Repo page streamed after its document: the pane it belongs to, then the side. */
const streamedList = (html: string, tab: string, list: string): string =>
  sections(html).find((section) => section.name === "list" && section.payload.tab === tab && section.payload.list === list)?.payload.html ?? "";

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
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" }), pr("acme/busy", 8, { inFlight: false, title: "Someone else's" })]));
  await store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 1, { inFlight: false })]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain("Fix the thing");
  expect(html).not.toContain("Someone else&#39;s");
  expect(html).toContain(`<h2><a href="/repo/acme/busy">`);
  expect(html).not.toContain(`<h2><a href="/repo/acme/quiet">`);
});

test("Home names itself in a visible h1 that says what the title says", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<h1>Home</h1>`);
  expect(html).toContain(`<title>Home · Forge View</title>`);
});

test("Home labels each repository's In-flight PRs and Pinned Issues, and leaves out the label it has no rows for", async () => {
  const { store, handler } = app();
  store.track("acme/both");
  store.track("acme/prs");
  store.track("acme/pins");
  await store.putRepo("acme/both", listing("acme/both", [pr("acme/both", 7, { title: "Both a PR" })]));
  await store.putRepo("acme/prs", listing("acme/prs", [pr("acme/prs", 8, { title: "Only a PR" })]));
  await store.putRepo("acme/pins", listing("acme/pins", []));
  store.putItem("acme/both", 12, pinnedIssue("acme/both", 12, { title: "Both a pin" }));
  store.putItem("acme/pins", 13, pinnedIssue("acme/pins", 13, { title: "Only a pin" }));
  store.pin("acme/both", 12);
  store.pin("acme/pins", 13);

  const html = await (await get(handler, "/")).text();
  const group = (repo: string): string => html.split(`<section class="repo-group" data-repo="${repo}">`)[1]!.split("</section>")[0]!;
  const label = (name: string): string => `<p class="muted group-label">${name}</p>`;

  // The label sits above the rows it names, In-flight PRs first.
  expect(group("acme/both")).toContain(label("In-flight PRs"));
  expect(group("acme/both")).toContain(label("Pinned Issues"));
  // The Pinned Issues label shares the box its rows sit in, which the Unpin of the last one takes.
  expect(group("acme/both")).toContain(`<div data-pin-group>${label("Pinned Issues")}`);
  expect(group("acme/both").indexOf(label("In-flight PRs"))).toBeLessThan(group("acme/both").indexOf("Both a PR"));
  expect(group("acme/both").indexOf(label("Pinned Issues"))).toBeLessThan(group("acme/both").indexOf("Both a pin"));
  // A section with no rows of one kind has no label for it.
  expect(group("acme/prs")).toContain("In-flight PRs");
  expect(group("acme/prs")).not.toContain("Pinned Issues");
  expect(group("acme/pins")).toContain("Pinned Issues");
  expect(group("acme/pins")).not.toContain("In-flight PRs");
});

test("Home whose Tracked Repositories hold nothing says so, and names ⌘K as the way to Search", async () => {
  const { store, handler } = app();
  store.track("acme/quiet");
  await store.putRepo("acme/quiet", listing("acme/quiet", []));

  const html = await (await get(handler, "/")).text();

  // The block is the page's own, shown because nothing was drawn over it.
  expect(html).toContain(`<div id="home-empty">`);
  expect(html).toContain(`<h2>Nothing on Home yet</h2>`);
  expect(html).toContain("Open a PR or pin an Issue in a Tracked Repository to see it here. Use ⌘K to search.");
  // The website's words name no command: tracking happens in Search, from the empty Allowlist.
  expect(html).not.toContain("Track a repository");
});

test("Home with rows drawn keeps its empty block hidden, and shown while nothing is drawn", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const rows = await (await get(handler, "/")).text();

  // A live update takes the attribute off instead of writing the words again (client/pin.ts), so
  // the words have to be in the page already: revealing it must not leave a bare Home heading.
  expect(rows).toContain(
    `<div id="home-empty" hidden><div class="empty-block"><h2>Nothing on Home yet</h2><p>Open a PR or pin an Issue in a Tracked Repository to see it here. Use ⌘K to search.</p>`,
  );
});

test("Home with an empty Allowlist centres the empty state, and offers the Search that tracks one", async () => {
  const { handler } = app();

  const html = await (await get(handler, "/")).text();
  const empty = html.slice(html.indexOf(`<div id="home-empty"`), html.indexOf(`</main>`));

  expect(empty).toContain(`<h2>No Tracked Repositories yet</h2>`);
  expect(empty).toContain("Track a GitHub repository to see your PRs and pinned Issues here.");
  // The button is Search's own door, so Enter on it opens the picker the sidebar opens (client/search.ts).
  expect(empty).toContain(`<button class="button" type="button" data-search-open>Track a repository</button>`);
  // Nothing is drawn, so nothing hides the block, and no heading sits over an empty list.
  expect(empty.startsWith(`<div id="home-empty">`)).toBe(true);
  expect(html).not.toContain(`class="nav-label"`);
});

test("Search says what typing a name does only while the Allowlist is empty", async () => {
  const { store, handler } = app();
  const placeholder = (html: string): string | undefined => /id="search-input"[\s\S]*?placeholder="([^"]*)"/.exec(html)?.[1];

  const untracked = await (await get(handler, "/")).text();
  expect(placeholder(untracked)).toBe("owner/name to track");

  store.track("acme/app");
  const tracked = await (await get(handler, "/")).text();
  expect(placeholder(tracked)).toBe("Search Items and Tracked Repositories");
});

test("Home shows a repository's Pinned Issues below its In-flight PRs, newest first, in the PR row's shape", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));
  store.putItem("acme/busy", 11, pinnedIssue("acme/busy", 11, { title: "Older pin", updatedAt: "2026-05-01T08:00:00Z" }));
  store.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12, { title: "Newer pin", updatedAt: "2026-05-03T08:00:00Z" }));
  store.pin("acme/busy", 11);
  store.pin("acme/busy", 12);

  const html = await (await get(handler, "/")).text();
  // Every row starts at `<div class="pr-row`, whether it is a PR's or a Pinned Issue's.
  const rows = html.split(`<div class="pr-row`).slice(1);

  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain("Fix the thing");
  expect(rows[1]).toContain("Newer pin");
  expect(rows[2]).toContain("Older pin");

  const pin = rows[1]!;
  expect(pin).toContain(`<span class="pr-icon state-open">${ISSUE_ICON}</span>`);
  expect(pin).toContain(`<a class="pr-num" href="https://github.com/acme/busy/issues/12" target="_blank" rel="noreferrer">#12</a>`);
  expect(pin).toContain(`<a class="pr-title item-ref" href="/item/acme/busy/12" data-gh-item="acme/busy#12" title="Newer pin">Newer pin</a>`);
  // The PR row's three flag slots, empty, so the age column stays aligned; the only control is the
  // Unpin button, which takes no column of its own.
  expect(pin.match(/class="pr-flag"/g)).toHaveLength(3);
  expect(pin).toContain(`aria-label="Unpin #12"`);
  expect(pin).toContain(`<time class="pr-updated" datetime="2026-05-03T08:00:00Z"`);
  // A PR row is not a Pinned Issue, so it has nothing to unpin.
  expect(rows[0]).not.toContain("data-unpin");
});

test("a row's title is its tooltip too, escaped like the text, so a clipped one still reads whole", async () => {
  const { store, handler } = app();
  const title = `feat(state_repo_apps): add "reactive" label hydration & more`;
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title })]));

  const escaped = `feat(state_repo_apps): add &quot;reactive&quot; label hydration &amp; more`;
  // Home's rows and a repository's rows clip their titles the same way, so both say the whole one.
  for (const page of ["/", "/repo/acme/busy"]) {
    expect(await (await get(handler, page)).text()).toContain(`title="${escaped}">${escaped}</a>`);
  }
});

test("a Pinned Issue's row says so in a class of its own, and the PR rows above it do not", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));
  store.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12, { title: "Newer pin" }));
  store.pin("acme/busy", 12);

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<div class="pr-row pinned">`);
  expect(html).toContain(`<div class="pr-row">`);
});

test("a repository with Pinned Issues and no In-flight PRs still gets a section", async () => {
  const { store, handler } = app();
  store.track("acme/pins");
  await store.putRepo("acme/pins", listing("acme/pins", [pr("acme/pins", 3, { inFlight: false })]));
  store.putItem("acme/pins", 5, pinnedIssue("acme/pins", 5, { title: "Only a pin" }));
  store.pin("acme/pins", 5);

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<h2><a href="/repo/acme/pins">acme/pins</a>`);
  expect(html).toContain("Only a pin");
});

test("a Pinned Issue that closes leaves Home, and its pin goes with it", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", []));
  store.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12, { title: "Closing pin" }));
  store.pin("acme/busy", 12);

  expect(await (await get(handler, "/")).text()).toContain("Closing pin");

  store.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12, { title: "Closing pin", state: "CLOSED" }));
  const html = await (await get(handler, "/")).text();

  expect(html).not.toContain("Closing pin");
  expect(store.pins()).toEqual([]);
});

test("a streamed Home section drops a Pinned Issue its own refresh found closed", async () => {
  const poller = fakePoller(["acme/busy"], {
    onRefresh: async (repo) => {
      await store?.putRepo(repo, listing(repo, [], { closedLast30Days: [fullIssue(repo, 12, { state: "CLOSED" })] }));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/busy");
  s.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12, { title: "Closing pin" }));
  s.pin("acme/busy", 12);

  const html = await (await get(handler, "/")).text();

  // The refresh is what tells the store the Issue closed, and the streamed section reads the pins
  // after it, so the row it would have drawn is gone.
  expect(s.pins()).toEqual([]);
  expect(settled(html)).not.toContain("Closing pin");
  expect(sections(html).find((section) => section.name === "repo")?.payload.html).toBe("");
  // Nothing is left to draw, so the page's own block is what Home says, and the stream only shows it:
  // the words were in the document, hidden under the skeleton (client/sections.ts).
  expect(documentOf(html)).toContain(`<div id="home-empty" hidden><div class="empty-block"><h2>Nothing on Home yet</h2>`);
  expect(sections(html).map((section) => section.name)).toContain("empty");
});

test("a repository whose Pins are all Home shows streams its section in once its refresh cached the listing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-home-"));
  try {
    const path = join(dir, "forge-view.db");
    const first = openStore(path, fakeClock());
    first.track("acme/pins");
    first.putItem("acme/pins", 5, pinnedIssue("acme/pins", 5, { title: "Only a pin" }));
    first.pin("acme/pins", 5);
    first.close();
    // A cache schema bump drops every cached row and keeps the owner's pins: the pin is the only
    // thing the store knows about the Issue until the refresh brings the listing.
    const raw = new Database(path);
    raw.exec("PRAGMA user_version = 999");
    raw.close();

    const poller = fakePoller(["acme/pins"], {
      onRefresh: async (repo) => {
        await store?.putRepo(repo, listing(repo, [], { openIssues: [fullIssue(repo, 5, { title: "Only a pin" })] }));
      },
    });
    const { store: s, handler } = app({ store: openStore(path, fakeClock()), poller });
    expect(s.pins()).toEqual([{ repo: "acme/pins", number: 5 }]);

    const html = await (await get(handler, "/")).text();
    const streamed = sections(html).find((section) => section.name === "repo")?.payload.html;

    expect(streamed).toContain("Only a pin");
    expect(settled(html)).toContain("Only a pin");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repository whose refresh throws says why under that repository, and Home's other sections still stream", async () => {
  const poller = fakePoller(["acme/broken", "acme/fresh"], {
    onRefresh: async (repo) => {
      if (repo === "acme/broken") throw new Error("the store refused the write");
      await store?.putRepo(repo, listing(repo, [pr(repo, 3, { title: "Brand new" })]));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/broken");
  s.track("acme/fresh");

  const html = await (await get(handler, "/")).text();
  const streamed = (repo: string): string =>
    sections(html).find((section) => section.name === "repo" && section.payload.repo === repo)?.payload.html ?? "";

  // One failure, one message: the repository's own line, where its section stands. The document's
  // own error line would say the same thing a second time.
  expect(streamed("acme/broken")).toContain("could not refresh: the store refused the write");
  expect(settled(html)).toContain("could not refresh: the store refused the write");
  // One repository's read failing is not the page's: the repositories after it still stream in.
  expect(streamed("acme/fresh")).toContain("Brand new");
  expect(sections(html).map((section) => section.name)).not.toContain("error");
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

test("a client bundle goes out gzipped to a client that takes gzip, and as it stands to one that does not", async () => {
  const { handler } = app({ assets: new Map([["app.js", "// app"]]) });

  const zipped = await handler(asking("/assets/app.js"));
  expect(zipped.headers.get("content-encoding")).toBe("gzip");
  expect(zipped.headers.get("vary")).toBe("accept-encoding");
  expect(unzipped(await zipped.arrayBuffer())).toBe("// app");

  const plain = await get(handler, "/assets/app.js");
  expect(plain.headers.get("content-encoding")).toBeNull();
  expect(await plain.text()).toBe("// app");
});

test("the stylesheet is a linked asset under its content hash, cached forever, and gzipped when asked", async () => {
  const { handler } = app();

  const page = await (await get(handler, "/")).text();
  const href = /<link rel="stylesheet" href="([^"]+)">/.exec(page)?.[1] ?? "";

  expect(page).not.toContain("<style>");
  expect(href).toMatch(/^\/assets\/styles\.css\?v=[0-9a-z]+$/);

  const sheet = await get(handler, href);
  expect(sheet.headers.get("content-type")).toBe("text/css; charset=utf-8");
  expect(sheet.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(await sheet.text()).toBe(STYLES);

  const zipped = await handler(asking(href));
  expect(zipped.headers.get("content-encoding")).toBe("gzip");
  expect(unzipped(await zipped.arrayBuffer())).toBe(STYLES);
});

test("a page goes out gzipped to a client that takes gzip, and as it stands to one that does not", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));

  const zipped = await handler(asking("/"));
  expect(zipped.headers.get("content-encoding")).toBe("gzip");
  expect(zipped.headers.get("vary")).toBe("accept-encoding");
  expect(unzipped(await zipped.arrayBuffer())).toContain("Fix the thing");

  const plain = await get(handler, "/");
  expect(plain.headers.get("content-encoding")).toBeNull();
  expect(plain.headers.get("vary")).toBe("accept-encoding");
  expect(await plain.text()).toContain("Fix the thing");
});

test("a page still sends its sections one at a time when the client takes gzip", async () => {
  const poller = fakePoller(["acme/fresh"]);
  const readRepo = poller.refreshRepo;
  /** The GitHub read the test holds open until the shell has arrived. */
  let release = (): void => {};
  poller.refreshRepo = async (repo) => {
    await new Promise<void>((resolve) => (release = resolve));
    await readRepo(repo);
  };
  const { store: s, handler } = app({ poller });
  s.track("acme/fresh");

  const reader = (await handler(asking("/"))).body!.pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder();
  let shell = "";
  while (!shell.includes(`data-repo="acme/fresh"`)) {
    const { value, done } = await reader.read();
    if (done) break;
    shell += decoder.decode(value);
  }
  // The shell and its skeleton leave before GitHub answers: gzip does not hold the page back.
  expect(shell).toContain(`<div class="skel head">`);

  release();
  let rest = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) rest += decoder.decode(part.value);
  expect(rest).toContain(`__section("repo"`);
});

test("a client that cancels a gzipped page mid-stream leaves the server answering the next request", async () => {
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

    const response = await handler(asking("/item/acme/app/5"));
    expect(response.headers.get("content-encoding")).toBe("gzip");
    const reader = response.body!.getReader();
    await reader.read(); // the shell and the cached page, as gzip lets them out
    await reader.cancel(); // the tab is gone while its body is still with GitHub

    release();
    await settle();
    expect(rejections).toEqual([]);

    // The process is still there: the next tab gets its page.
    const next = await get(handler, "/");
    expect(next.status).toBe(200);
    expect(await next.text()).toContain(`<title>Home · Forge View</title>`);
  } finally {
    process.off("unhandledRejection", capture);
  }
});

test("cancelling a gzipped stream cancels the stream it reads, so the page's source learns the tab is gone", async () => {
  const rejections: unknown[] = [];
  const capture = (reason: unknown): number => rejections.push(reason);
  process.on("unhandledRejection", capture);
  try {
    /** A source shaped like a streamed page: one write, then the read GitHub never answers. */
    let cancelled = 0;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("shell"));
      },
      cancel() {
        cancelled += 1;
        // A failing cancel is still no unhandled rejection: the server keeps answering.
        throw new Error("source cancel boom");
      },
    });

    const reader = gzipped(source).getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();

    await settle();
    expect(cancelled).toBe(1);
    expect(rejections).toEqual([]);
  } finally {
    process.off("unhandledRejection", capture);
  }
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

test("a font face is cached for a day and not revalidated within it", async () => {
  const { handler } = app();

  const face = await get(handler, "/fonts/Geist-Regular.woff2");

  expect(face.status).toBe(200);
  expect(face.headers.get("content-type")).toBe("font/woff2");
  expect(face.headers.get("cache-control")).toBe("public, max-age=86400, immutable");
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
    onRefresh: async () => {
      await store?.putRepo("acme/fresh", listing("acme/fresh", [pr("acme/fresh", 3, { title: "Brand new" })]));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/fresh");

  const html = await (await get(handler, "/")).text();

  expect(poller.refreshed).toEqual(["acme/fresh"]);
  expect(html).toContain(`<section class="repo-group" data-repo="acme/fresh" data-waiting>`);
  expect(html).toContain("__section(\"repo\"");
  expect(html).toContain("Brand new");
});

test("a skeleton section says which repository it is waiting for, in a line the page announces", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/fresh"]) });
  s.track("acme/fresh");

  const html = await (await get(handler, "/")).text();

  // The page holds open while GitHub answers: the words say for whom, instead of three grey boxes.
  expect(html).toContain(`<p class="muted" role="status">fetching acme/fresh from GitHub…</p>`);
});

test("a poller error for a repository shows inline under its section", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/busy"], { errors: { "acme/busy": "HTTP 502" } }) });
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const html = await (await get(handler, "/")).text();

  expect(html).toContain(`<p class="repo-error">could not refresh: HTTP 502</p>`);
});

test("the hover card's data comes from the cache, and an unknown Item is a 404", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));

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
  await store.putRepo("acme/app", {
    ...listing("acme/app", [pr("acme/app", 7, { title: "Fix the thing", author: "alice" })]),
    openIssues: [issue("acme/app", 12, { title: "Something broken", author: "bob" })],
  });

  const html = await (await get(handler, "/repo/acme/app")).text();
  const rows = settled(html).split(`<div class="pr-row">`).slice(1);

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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { author: "alice" })]));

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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { author: null })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain("ghost");
  expect(row).not.toContain("<img");
});

test("a draft PR row on the Repo page shows GitHub's draft octicon in the state slot and no Draft flag", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { isDraft: true })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`<span class="pr-icon state-draft">${PR_DRAFT_ICON}</span>`);
  expect(row).not.toContain(String(PR_ICON));
  expect(row).not.toContain(`aria-label="Draft"`);
});

test("a PR row on the Repo page carries the same review and checks flags as Home's rows", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { reviewDecision: "APPROVED", checks: "PENDING" })]));

  const row = (await (await get(handler, "/repo/acme/app")).text()).split(`<div class="pr-row">`)[1] ?? "";

  expect(row).toContain(`aria-label="Review: approved"`);
  expect(row).toContain(`aria-label="Checks: running"`);
});

test("a Repo page's rows draw their icons from the page's one sprite instead of repeating the path data", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const busy = { reviewDecision: "APPROVED" as const, checks: "SUCCESS" as const, copilot: { verdict: "green" as const, pending: false } };
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, busy), pr("acme/app", 8, busy)]));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const rows = html.split(`<div class="pr-row">`).slice(1);

  // Each row's four icons are references: its state, its review flag, its checks dot and Copilot's mark.
  for (const row of rows) {
    expect(row.match(/<use href="#[\w-]+"\/>/g)).toHaveLength(4);
    expect(row).not.toContain("<path d=");
  }
  expect(rows[0]).toContain(`<use href="#i-pr"/>`);
  expect(rows[0]).toContain(`<use href="#i-approved"/>`);
  expect(rows[0]).toContain(`<use href="#i-checks"/>`);
  expect(rows[0]).toContain(`<use href="#i-copilot"/>`);
  // The words stay the row's: a referenced shape is still out of the accessibility tree.
  expect(rows[0]).toContain(`role="img" aria-label="Review: approved"`);

  // Every reference resolves, and the page defines each shape it draws exactly once.
  const referenced = [...html.matchAll(/<use href="#([\w-]+)"\/>/g)].map((match) => match[1]!);
  const defined = [...html.matchAll(/<symbol id="([\w-]+)"/g)].map((match) => match[1]!);
  expect(referenced.length).toBeGreaterThan(0);
  expect(referenced.filter((id) => !defined.includes(id))).toEqual([]);
  expect(defined.length).toBe(new Set(defined).size);
});

test("a repository with no cached listing streams its tabs and lists in once the poller has fetched it", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefresh: async () => {
      await store?.putRepo("acme/app", listing("acme/app", [pr("acme/app", 3, { title: "Brand new" })]));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(poller.refreshed).toEqual(["acme/app"]);
  expect(html).toContain(`<div id="repo-page" data-repo="acme/app" data-waiting><div class="item-sticky"><div class="skel head">`);
  expect(html).toContain(`__section("repo",{"repo":"acme/app"`);
  expect(html).toContain("Brand new");
  // The tabs arrive with the lists they count, in the section the browser puts in their place.
  expect(settled(html)).toContain(`data-tab="prs"`);
  expect(settled(html)).toContain(`data-pane="issues"`);
  expect(sections(html).filter((section) => section.name === "list")).toHaveLength(3); // and the lists themselves
});

test("a repository outside the Allowlist says so and is never fetched", async () => {
  const asked: string[] = [];
  const { handler } = app({ poller: fakePoller([], { onRefresh: (repo) => void asked.push(repo) }) });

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
  await store.putRepo("acme/app", listing("acme/app", []));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(html).toMatch(/Pull requests\s*<span class="count">\(0\)<\/span>/);
  expect(html).toMatch(/Issues\s*<span class="count">\(0\)<\/span>/);
  expect(settled(html)).toContain(`<p class="muted">No open pull requests.</p>`);
  expect(settled(html)).toContain(`<p class="muted">No open issues.</p>`);
});

test("the Repo page's document carries one list, and its stream carries the other three", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { title: "Open PR thing" })], {
    openIssues: [issue("acme/app", 12, { title: "Open issue thing" })],
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED", title: "Closed PR thing" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED", title: "Closed issue thing" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const document = html.slice(0, html.indexOf("<script>__section("));
  const streamed = sections(html);

  // The document opens on the list the page opens on; the other three wait where they will land.
  expect(document).toContain("Open PR thing");
  for (const waiting of ["Closed PR thing", "Open issue thing", "Closed issue thing"]) expect(document).not.toContain(waiting);
  expect(document.match(/class="pr-row"/g)).toHaveLength(1);
  // Each waiting list is the skeleton the owner sees in its place until its own section lands, and
  // the hook the ended-document check finds it by.
  expect(document.match(/<div class="repo-list" data-list="[a-z]+" data-waiting><div class="skel"><\/div>/g)).toHaveLength(3);

  // The stream carries one section per waiting list, in the order the page draws them.
  expect(streamed.map((section) => `${section.name}:${section.payload.tab}:${section.payload.list}`)).toEqual([
    "list:prs:closed",
    "list:issues:open",
    "list:issues:closed",
  ]);
  expect(streamed.map((section) => section.payload.repo)).toEqual(["acme/app", "acme/app", "acme/app"]);
  expect(streamed[0]?.payload.html).toContain("Closed PR thing");
  expect(streamed[1]?.payload.html).toContain("Open issue thing");
  expect(streamed[2]?.payload.html).toContain("Closed issue thing");
});

test("each Repo pane offers Open and Closed, the switch counting its own list while the tab keeps the open count", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7), pr("acme/app", 8)], {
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
  await store.putRepo("acme/app", listing("acme/app", [], {
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED", title: "Merged thing" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED", title: "Closed thing" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const merged = streamedList(html, "prs", "closed");
  const closed = streamedList(html, "issues", "closed");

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
  await store.putRepo("acme/app", listing("acme/app", [], {
    closedPRsLast30Days: [
      pr("acme/app", 4, { state: "CLOSED", closedAt: "2026-05-02T09:00:00Z", title: "Abandoned thing" }),
      pr("acme/app", 3, { state: "MERGED", title: "Merged thing" }),
    ],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const closed = streamedList(html, "prs", "closed");

  expect(closed).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
  expect(closed).toContain(`<a class="pr-title item-ref" href="/item/acme/app/4"`);
  expect(closed).toContain(`<span class="pr-icon state-merged">${MERGED_ICON}</span>`);
  expect(closed).toContain(`<a class="pr-title item-ref" href="/item/acme/app/3"`);
});

test("a draft closed without merging shows the closed PR octicon, while an open draft keeps the draft one", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 8, { isDraft: true })], {
    closedPRsLast30Days: [pr("acme/app", 4, { state: "CLOSED", isDraft: true, closedAt: "2026-05-02T09:00:00Z" })],
  }));

  const html = await (await get(handler, "/repo/acme/app")).text();
  const open = html.slice(html.indexOf(`<div class="repo-list" data-list="open">`));
  const closed = streamedList(html, "prs", "closed");

  expect(closed).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
  expect(closed).not.toContain(`state-draft`);
  expect(open).toContain(`<span class="pr-icon state-draft">${PR_DRAFT_ICON}</span>`);
});

test("an empty closed list says nothing was merged or closed in the last 30 days", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

  const html = await (await get(handler, "/repo/acme/app")).text();

  expect(settled(html)).toContain(`<p class="muted">No pull requests merged or closed in the last 30 days.</p>`);
  expect(settled(html)).toContain(`<p class="muted">No issues closed in the last 30 days.</p>`);
});

test("a row's number links to the Item on GitHub, so the browser's own menu can copy the link", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)], {
    closedPRsLast30Days: [pr("acme/app", 3, { state: "MERGED" })],
    closedLast30Days: [issue("acme/app", 9, { state: "CLOSED" })],
  }));

  const home = await (await get(handler, "/")).text();
  const repo = await (await get(handler, "/repo/acme/app")).text();

  expect(home).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/7" target="_blank" rel="noreferrer">#7</a>`);
  expect(repo).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/7" target="_blank" rel="noreferrer">#7</a>`);
  expect(streamedList(repo, "prs", "closed")).toContain(`<a class="pr-num" href="https://github.com/acme/app/pull/3" target="_blank" rel="noreferrer">#3</a>`);
  expect(streamedList(repo, "issues", "closed")).toContain(`<a class="pr-num" href="https://github.com/acme/app/issues/9" target="_blank" rel="noreferrer">#9</a>`);
});

test("a poller error for the repository shows inline on its Repo page", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"], { errors: { "acme/app": "HTTP 502" } }) });
  s.track("acme/app");
  await s.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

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
  await store.putRepo("acme/app", listing("acme/app", [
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
  await store.putRepo("acme/app", listing("acme/app", [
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
  await store.putRepo("acme/app", listing("acme/app", [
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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 1, { isDraft: true })]));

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

/** The PR the body write is about: the owner's own, open, from a branch called `widget`. */
const ownPr = (repo: string, number: number, extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(repo, number, { item: fullItem(repo, number, { author: "owner" }), ...extra });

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
    comments: [{ author: "bob", body: "hi", bodyHTML: "<p>hi</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(html).toContain(`<a class="user-ref" href="https://github.com/alice" target="_blank" rel="noreferrer"><img class="avatar" src="https://github.com/alice.png?size=40" alt="alice" title="alice"`);
  expect(itemPart(html, "history")).toContain(`<img class="avatar" src="https://github.com/bob.png?size=40" alt="bob" title="bob"`);
});

test("an Item and a comment with no author show ghost text and no avatar", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const base = detail("acme/app", 5);
  store.putItem("acme/app", 5, {
    ...base,
    item: { ...base.item, author: null },
    comments: [{ author: null, body: "hi", bodyHTML: "<p>hi</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
  });

  const html = await (await get(handler, "/item/acme/app/5")).text();

  // The header and the comment each show one ghost, where the author would be.
  expect(documentOf(html).match(/ghost/g)).toHaveLength(1);
  expect(itemPart(html, "history").match(/ghost/g)).toHaveLength(1);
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
  const diff = itemPart(html, "diff");

  expect(diff).toContain("Changed files · 2 files");
  expect(diff).toContain(`<span class="add-count">+2</span> <span class="del-count">−1</span></h2>`);
  expect(diff).toContain(`<span class="name">src/a.ts</span>`);
  expect(diff).toContain(`<span class="name">logo.png</span>`);
  // The patch's text stays escaped, now a span per token, so no character of it arrives as markup.
  expect(diff).not.toContain("<script>alert(1)");
  expect(diff).toContain("&lt;");
  expect(diff).toContain(">alert<");
  // The page is served with the line already coloured: the server waits for the highlighter rather
  // than sending plain code the browser has no way to colour.
  expect(diff).toContain('class="tk ');
  expect(diff).toContain(`<p class="muted">No diff shown</p>`);
  expect(diff).toContain(`data-diff-view="split"`);
});

test("a file that starts folded is served plain: a page never tokenises code nobody has opened", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const lines = Array.from({ length: 401 }, (_, i) => `+const a${i} = ${i};`);
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    files: [{ path: "src/folded.ts", additions: 401, deletions: 0, patch: ["@@ -0,0 +1,401 @@", ...lines].join("\n") }],
  }));

  const before = tokenisedLines();
  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(itemPart(html, "diff")).toContain(`<details class="file"><summary><span class="name">src/folded.ts`);
  expect(itemPart(html, "diff")).not.toContain('class="tk');
  expect(tokenisedLines()).toBe(before);
});

test("a file that starts open is read a frame's worth at a time, so a page behind a big Diff is not held", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const lines = Array.from({ length: 400 }, (_, i) => `+const a${i} = ${i};`);
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    files: [{ path: "src/big.ts", additions: 400, deletions: 0, patch: ["@@ -0,0 +1,400 @@", ...lines].join("\n") }],
  }));

  const order: string[] = [];
  const big = get(handler, "/item/acme/app/5").then((response) => {
    order.push("big");
    return response;
  });
  const quick = get(handler, "/").then((response) => {
    order.push("quick");
    return response;
  });

  // The Diff of 400 changed lines — the largest that starts open — tokenises in pieces of a frame a
  // call: the event loop turns between them, so the page asked for behind it is answered first
  // instead of waiting for the whole file.
  expect((await quick).status).toBe(200);
  const html = await (await big).text();
  expect(order).toEqual(["quick", "big"]);
  expect(itemPart(html, "diff")).toContain('class="tk ');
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
  identity: html.slice(html.indexOf(`id="item-meta"`), html.indexOf(`<h1 id="item-title">`)),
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
  // A state the stylesheet has no rule for still shows the badge: the fill falls back to the muted
  // grey it had before the pill, instead of `--state` resolving to nothing and the pill vanishing.
  expect(STYLES).toContain("background: var(--state, var(--muted))");
});

test("a PR closed while still a draft reads closed, not draft, in the head and the pinned line", async () => {
  const html = await itemPageOf({ state: "CLOSED", isDraft: true });
  const { identity } = rowsOf(html);
  const bar = html.slice(html.indexOf(`class="item-compact"`), html.indexOf(`class="tabs"`));

  expect(identity).toContain(`<span class="badge state-closed" role="img" title="Closed pull request" aria-label="Closed pull request">${PR_CLOSED_ICON}closed</span>`);
  expect(bar).toContain(`<span class="pr-icon state-closed">${PR_CLOSED_ICON}</span>`);
});

test("the identity row opens the head with the Agent button closing it, above the title", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const html = await (await get(handler, "/item/acme/busy/7")).text();
  const row = html.slice(html.indexOf(`<div class="row" id="item-meta">`), html.indexOf(`<h1 id="item-title">`));
  const title = html.slice(html.indexOf(`<h1 id="item-title">`), html.indexOf(`</h1>`) + `</h1>`.length);
  /** One rule's declarations, as the stylesheet writes them. */
  const rule = (selector: string): string => {
    const start = STYLES.indexOf(`${selector} {`);
    return STYLES.slice(start, STYLES.indexOf("}", start));
  };

  // Row one says what the Item is: its state, its number, who touched it and when.
  expect(row).toContain(`<span class="badge state-open" role="img" title="Open pull request" aria-label="Open pull request">${PR_ICON}open</span>`);
  expect(row).toContain(`class="gh-ref"`);
  expect(row).toContain(`updated <time datetime="2026-05-01T09:00:00Z">May 1, 2026</time>`);
  // The Agent button is that row's last child, after the author and date that `.meta-end` pushes right,
  // and the Agent's verbs stay the panel's, not its.
  const end = row.indexOf("meta-end");
  const agentsAt = row.indexOf(`<span class="item-agents">`);
  expect(end).toBeGreaterThan(-1);
  expect(agentsAt).toBeGreaterThan(end);
  expect(row.slice(agentsAt)).toMatch(/^<span class="item-agents">[\s\S]*<\/span><\/div>\s*$/);
  expect(row).not.toContain(`id="agent-menu"`);
  // Row two is the title and nothing else.
  expect(title).toBe(`<h1 id="item-title">PR 7</h1>`);
  // The button keeps its width wherever it sits, so a narrow row cannot squash it.
  expect(rule(".item-agents")).toContain("flex: none");
  // The title fills its first line; only a lone word is kept off the last one.
  expect(rule("#item-title")).toContain("text-wrap: pretty");
  expect(STYLES).not.toContain(".item-title-text");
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
    id: `PRR_${author}_${submittedAt}`, author, state, submittedAt, body: "", bodyHTML: "", url: `https://x/${author}`,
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
  // The page arrived from nothing: its skeleton draws a slot for every part a section fills, so the
  // sections have somewhere to land — the tabs over the panes, an Item no listing described yet.
  for (const part of ITEM_PARTS) expect(documentOf(html)).toContain(`data-part="${part}"`);
});

test("a cold Issue's read takes away the Diff slot its skeleton guessed", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefreshItem: (repo, kind, number) => {
      if (kind === "issue") store?.putItem(repo, number, detail(repo, number, { item: fullItem(repo, number, { kind: "issue" }) }));
    },
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const html = await (await get(handler, "/item/acme/app/9")).text();

  // The skeleton drew a Diff pane only because the kind was unknown. The read says Issue, so the
  // stream takes the guess away rather than leaving a slot no section would ever fill.
  expect(documentOf(html)).toContain(`data-part="diff"`);
  expect(streamedParts(html)).toContain("diff");
  expect(itemPart(html, "diff")).toBe("");
  // The panes the Issue does have land as usual.
  expect(itemPart(html, "history")).toContain(`id="panel-history"`);
  expect(documentOf(html)).toContain(`data-part="diff" data-waiting`);
});

test("an Item never fetched shows the header its summary already knows while the read runs", async () => {
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"]) });
  s.track("acme/app");
  await s.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { title: "Fix the thing", state: "OPEN" })]));

  const html = await (await get(handler, "/item/acme/app/7")).text();

  expect(html).toContain(`<h1 id="item-title">Fix the thing</h1>`);
  expect(html).toContain(`<span class="badge state-open" role="img" title="Open pull request" aria-label="Open pull request">${PR_ICON}open</span>`);
  expect(html).toContain(`href="https://github.com/acme/app/pull/7"`);
  expect(html).toContain(`acme/app#7`);
  expect(html).toContain(`<div class="skel"></div>`); // the rest of the page is still to come
});

test("an Item's page carries each body's GitHub HTML in the page's own chunks, with no body fetched later", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "a comment", bodyHTML: "<p>comment <em>html</em></p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
  }));

  const next = chunks(await get(handler, "/item/acme/app/5"));
  const page = await next();
  let rest = "";
  for (let chunk = await next(); chunk; chunk = await next()) rest += chunk;
  const html = page + rest;

  // The Item's own body is in the document; the comment's arrives with the History tab's section.
  expect(page).toContain("Add the widget");
  expect(page).toContain(`id="graph-slot"`);
  expect(page).toContain(`<div class="md"><p>Widget **body**</p></div>`);
  expect(itemPart(html, "history")).toContain(`<div class="md"><p>comment <em>html</em></p></div>`);
  expect(html).not.toContain(`<pre class="body">`);
  // No body is left for the browser to fetch: the render carried every one.
  expect(html).not.toContain(`__section("markdown"`);
});

test("a refreshed Item is sent as the page's parts, its bodies already in place", async () => {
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
  // The tabs the document left out arrive first, from the read it already made...
  expect(sections(html).map((section) => section.payload.part).slice(0, 2)).toEqual(["history", "diff"]);
  // ...then the refreshed copy, in the parts it draws.
  expect(itemPart(html, "head")).toContain("Renamed since the click");
  expect(itemPart(html, "overview")).toContain(`<div class="md"><p>New **body**</p></div>`);
  expect(itemPart(html, "overview")).not.toContain(`<pre class="body">`);
});

/** The parts an Item page's stream carried, in the order the sections arrived. */
const streamedParts = (html: string): Array<string | undefined> =>
  sections(html)
    .filter((section) => section.name === "item")
    .map((section) => section.payload.part);

test("a poll whose copy renders the same page sends no part at all, so nothing on screen is touched", async () => {
  const poller = fakePoller(["acme/app"], { onRefreshItem: (repo, _kind, number) => store?.putItem(repo, number, detail(repo, number)) });
  const { store: s, handler, clock } = app({ poller });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));
  clock.advance(60_000); // a new fetchedAt, and the very same page

  const html = await (await get(handler, "/item/acme/app/5")).text();

  // Only the tabs the document left out travelled: re-sending a part the page already shows
  // would re-mount its graph, drop its focus and move everything under it.
  expect(streamedParts(html)).toEqual(["history", "diff"]);
});

test("a poll of an unchanged Issue sends no part at all, not even the empty Diff the page never had", async () => {
  const poller = fakePoller(["acme/app"], { onRefreshItem: (repo, _kind, number) => store?.putItem(repo, number, detail(repo, number, { item: fullItem(repo, number, { kind: "issue" }) })) });
  const { store: s, handler, clock } = app({ poller });
  s.track("acme/app");
  s.putItem("acme/app", 6, detail("acme/app", 6, { item: fullItem("acme/app", 6, { kind: "issue" }) }));
  clock.advance(60_000); // a new fetchedAt, and the very same page

  const html = await (await get(handler, "/item/acme/app/6")).text();

  // An Issue draws no Diff pane at all. The page has no such part and the fresh read has none
  // either, which is the same page: a poll that sent `diff` with empty markup would be sending a
  // removal of a slot that was never there.
  expect(streamedParts(html)).toEqual(["history"]);
});

test("a poll that renamed the Item sends the header's parts alone, and leaves every tab it did not", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefreshItem: (repo, kind, number) => {
      if (kind !== "pr") return;
      const held = store?.getItem(repo, number)?.value;
      // The one field the poll changed: the copy it hands back is otherwise the one on screen.
      if (held) store?.putItem(repo, number, { ...held, item: { ...held.item, title: "Renamed since the click" } });
    },
  });
  const { store: s, handler, clock } = app({ poller });
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));
  clock.advance(60_000);

  const html = await (await get(handler, "/item/acme/app/5")).text();

  // The name is written twice: in the head, and in the line the head scrolls under. (An Item with
  // Links writes it a third time, on the graph's own node, so its Overview would travel as well.)
  expect(streamedParts(html)).toEqual(["history", "diff", "head", "bar"]);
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

test("a cold Item paints its skeleton before GitHub answers", async () => {
  const poller = fakePoller(["acme/app"], {
    onRefreshItem: (repo, kind, number) => {
      if (kind === "issue") store?.putItem(repo, number, detail(repo, number));
    },
  });
  const read = poller.refreshItem;
  /** The GitHub read the test holds open until the page's first bytes have arrived. */
  let release = (): void => {};
  let held = false;
  poller.refreshItem = async (repo, kind, number, refresh) => {
    if (!held) {
      held = true;
      await new Promise<void>((resolve) => (release = resolve));
    }
    return read(repo, kind, number, refresh);
  };
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const reader = (await handler(asking("/item/acme/app/9"))).body!.pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder();
  let first = "";
  while (!first.includes(`id="item-page"`)) {
    const { value, done } = await reader.read();
    if (done) break;
    first += decoder.decode(value);
  }
  // The shell and its skeleton leave before GitHub answers: a cold page does not wait for the read.
  expect(first).toContain(`<div class="skel">`);

  release();
  let rest = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
  expect(rest).toContain(`__section("item"`);
});

test("an Item GitHub does not resolve swaps the not-found section into the skeleton it streamed", async () => {
  const poller = fakePoller(["acme/app"], {
    errors: { "acme/app": "GraphQL: Could not resolve to an Issue with the number of 999999." },
    itemRefreshFails: true,
  });
  const { store: s, handler } = app({ poller });
  s.track("acme/app");

  const res = await get(handler, "/item/acme/app/999999");
  const html = await res.text();

  // The page painted before gh was asked, so the answer cannot take its status back: a 200 with the
  // not-found section in place of the skeleton.
  expect(res.status).toBe(200);
  expect(documentOf(html)).toContain(`<div class="skel">`);
  const swap = sections(html).find((section) => section.name === "notfound")?.payload.html ?? "";
  expect(swap).toContain(`<h1>Not found</h1>`);
  expect(swap).toContain("No Issue or PR #999999 in acme/app");
  expect(swap).toContain(`<a href="/">back home</a>`); // the same way home the 404 draws
  // gh's words for a node it does not have are the server's to read, not the owner's.
  expect(html).not.toContain("could not load");
  expect(html).toContain(`class="sidebar"`); // the page keeps the site around it
});

test("an unknown path is a 404 in the layout with a way Home, and a route a program reads stays bare", async () => {
  const { handler } = app();

  const res = await get(handler, "/nothing");
  const html = await res.text();

  expect(res.status).toBe(404);
  expect(html).toContain("No page at /nothing");
  expect(html).toContain(`class="sidebar"`);
  expect(html).toContain(`<a href="/">back home</a>`);

  // A path under an API head is a program's: its 404 is the text one, never a page.
  const api = await get(handler, "/api/nothing");
  expect(api.status).toBe(404);
  expect(await api.text()).toBe("not found");
});

test("an Item numbered with anything but digits is a 404 in the layout, never a skeleton", async () => {
  const asked: string[] = [];
  const { store: s, handler } = app({ poller: fakePoller(["acme/app"], { onRefreshItem: (repo) => asked.push(repo) }) });
  s.track("acme/app");

  const res = await get(handler, "/item/acme/app/abc");
  const html = await res.text();

  // The answer is known without asking gh, so the status is the real one and nothing streams.
  expect(res.status).toBe(404);
  expect(html).toContain("No Issue or PR #abc in acme/app");
  expect(html).toContain(`class="sidebar"`);
  expect(asked).toEqual([]);
  expect(html).not.toContain(`__section("notfound"`);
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

test("an untracked stub offers to track the repository, and the Item it named", async () => {
  const { handler } = app();

  const item = await (await get(handler, "/item/other/thing/3")).text();
  expect(item).toContain(`<button class="button" type="button" data-track="other/thing" data-track-number="3">Track</button>`);
  expect(item).toContain(`<span class="track-error" role="status" data-track-error></span>`);

  const repo = await (await get(handler, "/repo/other/thing")).text();
  expect(repo).toContain(`<button class="button" type="button" data-track="other/thing">Track</button>`);
  expect(repo).toContain(`<span class="track-error" role="status" data-track-error></span>`);
});

test("every page marks its GitHub link for the copy chord, with the title and the keys", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5));
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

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
  const comment = (body: string, createdAt: string) => ({ author: "bob", body, bodyHTML: `<p>${body}</p>`, createdAt, url: "https://x/c", path: null, line: null, reviewId: null });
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
    comments: [{ author: "bob", body: "late", bodyHTML: "<p>late</p>", createdAt: "2026-05-02T23:30:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
  }));

  const html = await (await get(handler, "/item/acme/app/5")).text();

  expect(itemPart(html, "history")).toContain(`<time datetime="2026-05-02T23:30:00Z">May 2, 2026 at 23:30</time>`);
});

test("History shows a review body with its state at submittedAt and skips empty-body reviews", async () => {
  const review = (body: string, state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED", submittedAt: string) => ({ id: `PRR_${submittedAt}`, author: "copilot", body, bodyHTML: `<p>${body}</p>`, state, submittedAt, url: "https://x/review" });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    comments: [{ author: "bob", body: "older-comment", bodyHTML: "<p>older-comment</p>", createdAt: "2026-05-01T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
    reviews: [
      review("Pull request overview", "COMMENTED", "2026-05-02T10:00:00Z"),
      review("", "APPROVED", "2026-05-03T10:00:00Z"),
      review("please fix", "CHANGES_REQUESTED", "2026-05-04T10:00:00Z"),
    ],
  }));

  const history = itemPart(await (await get(handler, "/item/acme/app/5")).text(), "history");
  const order = ["please fix", "Pull request overview", "older-comment"].map((text) => history.indexOf(text));

  expect(order.every((at) => at > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(history).toContain("changes requested");
  expect(history).not.toContain(">approved<");
  expect(history.match(/class="comment review"/g)?.length).toBe(2);
});

test("a review state outside the label map shows its own words, not 'undefined', and its class is escaped", async () => {
  const review = (body: string, state: string, submittedAt: string) =>
    ({ id: `PRR_${submittedAt}`, author: "copilot", body, bodyHTML: `<p>${body}</p>`, state: state as Review["state"], submittedAt, url: "https://x/review" });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    reviews: [
      review("dismissed-body", "DISMISSED", "2026-05-02T10:00:00Z"),
      review("unknown-body", "FUTURE_STATE", "2026-05-03T10:00:00Z"),
      review("quoted-body", `A"B`, "2026-05-04T10:00:00Z"),
    ],
  }));

  const history = itemPart(await (await get(handler, "/item/acme/app/5")).text(), "history");

  expect(history).toContain(`<span class="review-state dismissed">dismissed</span>`);
  expect(history).toContain(`<span class="review-state future_state">future state</span>`);
  expect(history).toContain(`<span class="review-state a&quot;b">a&quot;b</span>`);
  expect(history).not.toContain("undefined");
});

test("a commit row is an icon with the date as its tooltip, no 'commit' word and no visible date, author beside the headline", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, {
    commits: [{ oid: "abc1234def", abbreviatedOid: "abc1234", headline: "the-headline", author: "alice", committedDate: "2026-05-01T10:00:00Z", url: "https://x/commit" }],
  }));

  const history = itemPart(await (await get(handler, "/item/acme/app/5")).text(), "history");
  const row = history.match(/<div class="commit">.*?<\/div>/s)?.[0] ?? "";

  expect(row).toContain(`<svg class="commit-icon"`);
  expect(row).toMatch(/title="[^"]*2026[^"]*"/);
  expect(row).toMatch(/aria-label="[^"]*2026[^"]*"/);
  expect(row).not.toContain(">commit<");
  expect(row.replace(/<svg.*?<\/svg>/s, "").replace(/(title|aria-label)="[^"]*"/g, "")).not.toMatch(/ago|2026|May/);
  expect(row.indexOf("the-headline")).toBeLessThan(row.indexOf("alice"));
});

test("a resolved review thread is collapsed and an open one is not", async () => {
  const thread = (resolved: boolean) => ({ resolved, outdated: false, comments: [{ author: "bob", body: "x", bodyHTML: "<p>x</p>", createdAt: "2026-05-03T10:00:00Z", url: "https://x", path: "a.ts", line: 1, reviewId: null }] });
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 5, detail("acme/app", 5, { reviewThreads: [thread(true), thread(false)] }));

  const history = itemPart(await (await get(handler, "/item/acme/app/5")).text(), "history");

  expect(history).toContain(`<details class="thread resolved">`);
  expect(history).toContain(`<details class="thread" open>`);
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
  return match ? (JSON.parse(match[1]!) as { focus: string; nodes: Array<{ id: string; kind: string | null; state: string | null; title: string }>; edges: Array<{ source: string; target: string; kind: string }> }) : null;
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

  expect(graph.edges).toEqual([{ source: "acme/app#1", target: "acme/app#2", kind: "mention" }]);
});

test("the Relation Graph has the focus, its Link targets and the cached Items that link to it, with closing flags", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const links: Link[] = [{ repo: "acme/app", number: 2, kind: "closing" }, { repo: "acme/app", number: 3, kind: "mention" }];
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 2, { title: "Cached target", state: "MERGED" }), pr("acme/app", 5, { links: [{ repo: "ACME/app", number: 1, kind: "closing" }] })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links })));

  const html = await (await get(handler, "/item/acme/app/1")).text();
  const graph = graphOf(html)!;

  expect(graph.focus).toBe("acme/app#1");
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(["acme/app#1", "acme/app#2", "acme/app#3", "acme/app#5"]);
  expect(graph.nodes.find((node) => node.id === "acme/app#2")).toMatchObject({ kind: "pr", state: "MERGED", title: "Cached target" });
  expect(graph.nodes.find((node) => node.id === "acme/app#3")).toMatchObject({ kind: null, state: null }); // not cached: neutral
  expect(graph.edges).toContainEqual({ source: "acme/app#1", target: "acme/app#2", kind: "closing" });
  expect(graph.edges).toContainEqual({ source: "acme/app#1", target: "acme/app#3", kind: "mention" });
  expect(graph.edges).toContainEqual({ source: "acme/app#5", target: "acme/app#1", kind: "closing" });
  expect(html).not.toContain("one hop");
  expect(html).toContain(`<details class="graph-legend"><summary>Legend</summary>`); // collapsed: no `open`
});

test("the graph legend speaks the app icon's language: rounded square PR, circle Issue, ink hub, thick solid closing stem, thin dashed mention", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 2, kind: "closing" }] })));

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
  expect(legend).toContain("sub-issue");
  expect(legend).not.toContain("arrow"); // the edges carry no arrowhead any more
});

for (const closings of [[true, false], [false, true]]) {
  test(`duplicate outgoing Links to one Item, mixed casing, closing ${closings.join(" then ")}: one closing edge`, async () => {
    const { store, handler } = app();
    store.track("acme/app");
    const links: Link[] = [
      { repo: "acme/app", number: 2, kind: closings[0] ? "closing" : "mention" },
      { repo: "ACME/App", number: 2, kind: closings[1] ? "closing" : "mention" },
    ];
    store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links })));

    const graph = graphOf(await (await get(handler, "/item/acme/app/1")).text())!;

    expect(graph.edges).toEqual([{ source: "acme/app#1", target: "acme/app#2", kind: "closing" }]);
  });
}

test("duplicate incoming Links, plain then closing, make one closing edge", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  const links: Link[] = [{ repo: "acme/app", number: 1, kind: "mention" }, { repo: "ACME/app", number: 1, kind: "closing" }];
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 5, { links })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 7, kind: "mention" }] })));

  const graph = graphOf(await (await get(handler, "/item/acme/app/1")).text())!;

  expect(graph.edges).toContainEqual({ source: "acme/app#5", target: "acme/app#1", kind: "closing" });
  expect(graph.edges.filter((edge) => edge.source === "acme/app#5")).toHaveLength(1);
});

test("a Link into an untracked repository is a node and never a fetch", async () => {
  const asked: string[] = [];
  const { store, handler } = app({ poller: fakePoller(["acme/app"], { onRefreshItem: (repo) => asked.push(repo) }) });
  store.track("acme/app");
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "other/thing", number: 8, kind: "mention" }] })));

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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 2, { title: evil })]));
  store.putItem("acme/app", 1, withItem(pr("acme/app", 1, { links: [{ repo: "acme/app", number: 2, kind: "mention" }] })));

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
  await store.putRepo("acme/app", {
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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7, { isDraft: true })], {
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
  // Home is a page of rows: its column is the wide one (styles.ts).
  expect(html).toContain(`<main class="shell" id="main" data-shell="wide" tabindex="-1">`);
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

test("the sidebar's login may land after the first page, and the next page names it", async () => {
  let known: string | null = null;
  const { store, handler } = app({ login: () => known });
  store.track("acme/app");
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7)]));

  // The site serves before the login is known (D1): the page is whole, the user line is not there.
  const early = await (await get(handler, "/")).text();
  expect(early).toContain(`#7`);
  expect(early).not.toContain(`class="who"`);

  known = "vieitesss";
  const late = await (await get(handler, "/")).text();
  expect(late).toContain(`<span class="who"><a href="https://github.com/vieitesss"`);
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

test("a repository's sidebar entry carries the name the Untrack menu asks with, and is the one the page marks", async () => {
  const { store, handler } = app();
  store.track("acme/app");
  store.track("acme/tool");

  const html = await (await get(handler, "/repo/acme/tool")).text();
  const entry = (repo: string): string => {
    const at = html.indexOf(`data-sidebar-repo="${repo}"`);
    return at === -1 ? "" : html.slice(html.lastIndexOf("<a ", at), html.indexOf("</a>", at));
  };

  expect(entry("acme/app")).toContain(`href="/repo/acme/app"`);
  expect(entry("acme/app")).not.toContain(`class="active"`);
  // The page's own repository is the entry the client would leave Home from.
  expect(entry("acme/tool")).toContain(`class="active"`);
  expect(html).toContain(`<div class="nav-owner"><h2>acme</h2>`);
});

/**
 * The page's own `<head>` bootstrap, run as the browser runs it before the first paint: the stored
 * rail choice and the window's width go in, `<html data-sidebar>` comes out.
 */
const bootedRail = (html: string, { stored, narrow }: { stored: string | null; narrow: boolean }): string | undefined => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html.slice(html.indexOf("<head>")))?.[1] ?? "";
  const documentElement = { dataset: {} as Record<string, string> };
  new Function("document", "localStorage", "matchMedia", "window", script)(
    { documentElement },
    { getItem: (key: string) => (key === "forge-sidebar" ? stored : null) },
    () => ({ matches: narrow }),
    {},
  );
  return documentElement.dataset["sidebar"];
};

test("a phone's page draws the rail collapsed, and a wide window keeps the stored choice", async () => {
  const { handler } = app();

  const html = await (await get(handler, "/")).text();

  // With no stored choice, the window decides: a phone has no width to spare for the rail, a
  // desktop draws it open.
  expect(bootedRail(html, { stored: null, narrow: true })).toBe("collapsed");
  expect(bootedRail(html, { stored: null, narrow: false })).toBeUndefined();
  // The stored choice is the owner's on a desktop...
  expect(bootedRail(html, { stored: "collapsed", narrow: false })).toBe("collapsed");
  expect(bootedRail(html, { stored: "open", narrow: false })).toBeUndefined();
  // ...and it does not open the rail on a phone: only opening it in this view does.
  expect(bootedRail(html, { stored: "open", narrow: true })).toBe("collapsed");
});

test("a list page's column is the wide one, and an Item's prose keeps the reading column", async () => {
  const { store, handler } = app();
  store.track("acme/app");

  // Home and a Repo's lists are rows rather than prose: their titles are cut while the window has
  // room, so the shell takes the fluid width (styles.ts).
  expect(tagOf(await (await get(handler, "/")).text(), `<main class="shell"`)).toContain(`data-shell="wide"`);
  expect(tagOf(await (await get(handler, "/repo/acme/app")).text(), `<main class="shell"`)).toContain(`data-shell="wide"`);
  // An Item's Overview and History keep the 810px column the owner reads prose in, so the page
  // names no width of its own; only the Diff tab lifts the cap, which CSS reads off `html[data-tab]`.
  expect(tagOf(await (await get(handler, "/item/acme/app/1")).text(), `<main class="shell"`)).not.toContain(`data-shell=`);
});

/* ---------- Copilot: one icon per PR, one click asks for a balanced review ---------- */

/** The opening tag of whatever carries `marker`: its class, title and disabled state. */
const tagOf = (html: string, marker: string): string => {
  const at = html.indexOf(marker);
  return at === -1 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};

/** The app's own origin: a real browser POST reaches a loopback Host and names it in Origin. */
const HERE = "http://127.0.0.1:4747";
const post = (handler: ReturnType<typeof app>["handler"], path: string, headers: Record<string, string> = {}) =>
  handler(new Request(`${HERE}${path}`, { method: "POST", headers: { origin: HERE, ...headers } }));
/** A POST with a JSON body, as the client's own writes send one. */
const postJson = (handler: ReturnType<typeof app>["handler"], path: string, body: unknown) =>
  handler(
    new Request(`${HERE}${path}`, {
      method: "POST",
      headers: { origin: HERE, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

test("a PR Copilot never reviewed offers a request in the icon slot beside the flags", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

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
    await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { copilot: { verdict, pending: false } })]));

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
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { copilot: { verdict: null, pending: true } })]));

  const row = (await (await get(handler, "/")).text()).split(`<div class="pr-row">`)[1] ?? "";
  const button = tagOf(row, `data-copilot="acme/busy#7"`);

  expect(button).toContain(`class="copilot pending"`);
  expect(button).toContain(`title="Copilot: review pending"`);
  expect(button).toContain("disabled");
});

test("the owner's own draft offers no request button and shows only a status it has", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  await store.putRepo(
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
  await store.putRepo("acme/app", listing("acme/app", [pr("acme/app", 7), pr("acme/app", 3, { state: "MERGED", inFlight: false, copilot: null })]));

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
    onRefresh: (repo) => void refreshed.push(repo),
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

test("the Copilot route takes POST, and any other method is refused with the one it takes", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");

  const read = await get(handler, "/api/copilot-review/acme/busy/7");

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
});

/* ---------- Pinned Issues: the owner's own list, the app's third write ---------- */

const del = (handler: ReturnType<typeof app>["handler"], path: string, headers: Record<string, string> = {}) =>
  handler(new Request(`${HERE}${path}`, { method: "DELETE", headers: { origin: HERE, ...headers } }));

/** An Issue as its own page caches it, which is where the owner pins it from. */
const pinnedIssue = (repo: string, number: number, extra: Partial<Item> = {}): ItemDetail =>
  detail(repo, number, { item: fullIssue(repo, number, extra) });

test("a POST pins an open Issue and a DELETE unpins it, both idempotent", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  s.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12));

  expect((await post(handler, "/api/pin/acme/busy/12")).status).toBe(204);
  expect((await post(handler, "/api/pin/acme/busy/12")).status).toBe(204);
  expect(s.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  expect((await del(handler, "/api/pin/acme/busy/12")).status).toBe(204);
  expect((await del(handler, "/api/pin/acme/busy/12")).status).toBe(204);
  expect(s.pins()).toEqual([]);
});

test("the pin route takes POST and DELETE, and a read of it is a 405 that names both", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  s.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12));

  const read = await get(handler, "/api/pin/acme/busy/12");

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST, DELETE");
  expect(s.pins()).toEqual([]);
});

test("pinning is refused outside the Allowlist, for a PR and for a closed Issue", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));
  s.putItem("acme/busy", 13, pinnedIssue("acme/busy", 13, { state: "CLOSED" }));

  expect((await post(handler, "/api/pin/other/thing/12")).status).toBe(404);
  expect((await post(handler, "/api/pin/acme/busy/7")).status).toBe(409);
  expect((await post(handler, "/api/pin/acme/busy/13")).status).toBe(409);
  expect((await post(handler, "/api/pin/acme/busy/99")).status).toBe(404);
  expect((await post(handler, "/api/pin/acme/busy/seven")).status).toBe(404);
  expect((await del(handler, "/api/pin/other/thing/12")).status).toBe(404);
  expect(s.pins()).toEqual([]);
});

test("a refused pin answers with the sentence the owner reads, not the store's word for it", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));
  s.putItem("acme/busy", 13, pinnedIssue("acme/busy", 13, { state: "CLOSED" }));

  expect(await (await post(handler, "/api/pin/other/thing/12")).text()).toBe("This is not a Tracked Repository");
  expect(await (await post(handler, "/api/pin/acme/busy/7")).text()).toBe("Only an Issue can be pinned");
  expect(await (await post(handler, "/api/pin/acme/busy/13")).text()).toBe("A closed Issue cannot be pinned");
  expect(await (await post(handler, "/api/pin/acme/busy/99")).text()).toBe("This Issue is not known yet");
});

test("the Issue page's Pin button shows the pin the store holds, and only an open Issue gets one", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));
  s.putItem("acme/busy", 12, pinnedIssue("acme/busy", 12));
  s.putItem("acme/busy", 13, pinnedIssue("acme/busy", 13));
  s.putItem("acme/busy", 14, pinnedIssue("acme/busy", 14, { state: "CLOSED" }));
  s.putItem("acme/busy", 7, detail("acme/busy", 7));
  s.pin("acme/busy", 13);

  const open = await (await get(handler, "/item/acme/busy/12")).text();
  expect(open).toContain(`<button class="pin-toggle" type="button" data-pin="acme/busy#12" aria-pressed="false"`);
  expect(open).toContain(`title="Pin to home"`);
  expect(open).toContain(">Pin</button>");

  const pinned = await (await get(handler, "/item/acme/busy/13")).text();
  expect(pinned).toContain(`data-pin="acme/busy#13" aria-pressed="true"`);
  expect(pinned).toContain(`title="Unpin from home"`);
  expect(pinned).toContain(">Pinned</button>");

  // A PR and a closed Issue are no place to pin from.
  expect(await (await get(handler, "/item/acme/busy/7")).text()).not.toContain(`<button class="pin-toggle"`);
  expect(await (await get(handler, "/item/acme/busy/14")).text()).not.toContain(`<button class="pin-toggle"`);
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
    onRefresh: (repo) => void refreshed.push(`repo:${repo}`),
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
    onRefresh: (repo) => void refreshed.push(`repo:${repo}`),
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

test("the update route takes POST, and a read of it is a 405 that names it", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  s.putItem("acme/busy", 7, behind("acme/busy", 7));

  const read = await get(handler, "/api/update-branch/acme/busy/7");

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
});

test("a PR that is behind its base, and whose branch the owner may update, shows the button", async () => {
  const { store, handler } = app();
  store.track("acme/busy");
  store.putItem("acme/busy", 7, behind("acme/busy", 7));

  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const button = tagOf(page, `data-update-branch="acme/busy#7"`);

  expect(button).toContain(`<button class="button" type="button"`);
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

/* ---------- Tracking a repository from the web: one GitHub check, then the Allowlist ---------- */

test("the track route adds the repository under GitHub's spelling and starts refreshing it", async () => {
  const { runner, asked } = checking(200, () => "Acme/Busy");
  const poller = fakePoller([]);
  const { store: s, handler } = app({ githubRunner: runner, poller });

  const res = await post(handler, "/api/track/acme/busy");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ repo: "Acme/Busy" });
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
  expect(asked).toEqual(["acme/busy"]);
  expect(poller.refreshed).toEqual(["Acme/Busy"]);
});

test("a track GitHub does not know answers 404 with the words, and tracks nothing", async () => {
  const { runner } = checking(404);
  const { store: s, handler } = app({ githubRunner: runner });

  const res = await post(handler, "/api/track/acme/buz");

  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: "acme/buz not found, or you have no access" });
  expect(s.trackedRepositories()).toEqual([]);
});

test("a track that could not reach GitHub answers 502 with the words, and tracks nothing", async () => {
  const { runner } = checking(403);
  const poller = fakePoller([]);
  const { store: s, handler } = app({ githubRunner: runner, poller });

  const res = await post(handler, "/api/track/acme/busy");

  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: "Couldn't reach GitHub, try again" });
  expect(s.trackedRepositories()).toEqual([]);
  expect(poller.refreshed).toEqual([]);
});

test("the track route is a POST, and asks GitHub nothing before it is one", async () => {
  const { runner, asked } = checking();
  const { handler } = app({ githubRunner: runner });

  const read = await get(handler, "/api/track/acme/busy");

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
  expect(asked).toEqual([]);
});

test("the track route of a repository already on the Allowlist answers at once, without asking GitHub", async () => {
  const { runner, asked } = checking();
  const poller = fakePoller([]);
  const { store: s, handler } = app({ githubRunner: runner, poller });
  s.track("acme/busy");

  const res = await post(handler, "/api/track/ACME/Busy");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ repo: "acme/busy" });
  expect(asked).toEqual([]);
  expect(poller.refreshed).toEqual(["acme/busy"]);
});

/* ---------- Untracking a repository: what GitHub cannot give back ---------- */

/** A Thread as the store holds one between turns. */
const threadRow = (repo: string, number: number) => ({
  repo,
  number,
  sessionId: null,
  state: "idle",
  messages: [],
  activity: [],
  handoff: null,
  question: null,
  error: null,
});

/** A finished Agent Session as the store holds one, in the kind the route counts it under. */
const sessionRow = (repo: string, number: number, kind: "pr-body" | "resolve-conflicts") => ({
  repo,
  number,
  kind,
  state: "done",
  sessionId: null,
  startedAt: EPOCH,
  finishedAt: EPOCH,
  result: "Done.",
  error: null,
  activity: [],
});

test("untracking a repository with nothing to lose forgets it, cache and all", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");
  await s.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  const res = await post(handler, "/api/untrack/acme/busy");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ repo: "acme/busy" });
  expect(s.trackedRepositories()).toEqual([]);
  expect(s.getRepo("acme/busy")).toBeNull();
});

test("untracking a repository with Agent Sessions answers 409 with what it would delete, and changes nothing", async () => {
  const { store: s, handler } = app();
  s.track("acme/widgets");
  s.track("acme/gadgets");
  s.putAgentSession("acme/widgets", "thread:acme/widgets:42", threadRow("acme/widgets", 42));
  s.putAgentSession("acme/widgets", "thread:acme/widgets:43", threadRow("acme/widgets", 43));
  s.putAgentSession("acme/widgets", "acme/widgets:42:pr-body", sessionRow("acme/widgets", 42, "pr-body"));
  s.putAgentSession("acme/widgets", "acme/widgets:43:resolve-conflicts", sessionRow("acme/widgets", 43, "resolve-conflicts"));
  // Another repository's records are none of this repository's sentence.
  s.putAgentSession("acme/gadgets", "acme/gadgets:7:pr-body", sessionRow("acme/gadgets", 7, "pr-body"));

  const res = await post(handler, "/api/untrack/acme/widgets");

  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ confirm: "Its 2 Threads, 1 PR Body Update and 1 Conflict Resolution will be deleted." });
  // Nothing changed: the repository and every record are still there.
  expect(s.trackedRepositories()).toEqual(["acme/widgets", "acme/gadgets"]);
  expect(s.agentSessions()).toHaveLength(5);
});

test("untracking a repository whose only loss is its Pinned Issues answers 409 naming them, and changes nothing", async () => {
  const { store: s, handler } = app();
  s.track("acme/widgets");
  s.track("acme/gadgets");
  s.putItem("acme/widgets", 5, pinnedIssue("acme/widgets", 5));
  s.putItem("acme/widgets", 6, pinnedIssue("acme/widgets", 6));
  s.pin("acme/widgets", 5);
  s.pin("acme/widgets", 6);
  // Another repository's pins are none of this repository's sentence.
  s.putItem("acme/gadgets", 7, pinnedIssue("acme/gadgets", 7));
  s.pin("acme/gadgets", 7);

  const res = await post(handler, "/api/untrack/acme/widgets");

  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ confirm: "Its 2 Pinned Issues will be deleted." });
  expect(s.trackedRepositories()).toEqual(["acme/widgets", "acme/gadgets"]);
  expect(s.pins()).toHaveLength(3);
});

test("untracking a repository with a Pinned Issue and a Thread names both in one sentence", async () => {
  const { store: s, handler } = app();
  s.track("acme/widgets");
  s.putItem("acme/widgets", 5, pinnedIssue("acme/widgets", 5));
  s.pin("acme/widgets", 5);
  s.putAgentSession("acme/widgets", "thread:acme/widgets:42", threadRow("acme/widgets", 42));

  const res = await post(handler, "/api/untrack/acme/widgets");

  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ confirm: "Its 1 Pinned Issue and 1 Thread will be deleted." });
});

test("untracking a repository with confirmed=1 deletes its Pinned Issues too", async () => {
  const { store: s, handler } = app();
  s.track("acme/widgets");
  s.track("acme/gadgets");
  s.putItem("acme/widgets", 5, pinnedIssue("acme/widgets", 5));
  s.putItem("acme/gadgets", 7, pinnedIssue("acme/gadgets", 7));
  s.pin("acme/widgets", 5);
  s.pin("acme/gadgets", 7);

  const res = await post(handler, "/api/untrack/acme/widgets?confirmed=1");

  expect(res.status).toBe(200);
  // The other repository keeps its pin.
  expect(s.pins()).toEqual([{ repo: "acme/gadgets", number: 7 }]);
});

test("untracking a repository with confirmed=1 stops its runs and deletes its Agent Sessions", async () => {
  const signals: AbortSignal[] = [];
  // A run that never ends, as one waiting on the SDK does not: only a stop takes it away.
  const agentRunner: AgentRunner = {
    async *run(_prompt, options) {
      signals.push(options.signal!);
      await new Promise<void>(() => {});
    },
  };
  const { store: s, handler } = app({ agentRunner });
  s.track("acme/widgets");
  s.track("acme/gadgets");
  s.putItem("acme/widgets", 42, ownPr("acme/widgets", 42));
  s.putItem("acme/gadgets", 7, ownPr("acme/gadgets", 7));

  expect((await postJson(handler, "/api/thread/acme/widgets/42/messages", { text: "What changed?" })).status).toBe(202);
  expect((await post(handler, "/api/agent/pr-body/acme/widgets/42")).status).toBe(202);
  expect((await post(handler, "/api/agent/pr-body/acme/gadgets/7")).status).toBe(202);
  expect(s.agentSessions()).toHaveLength(3);

  const res = await post(handler, "/api/untrack/acme/widgets?confirmed=1");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ repo: "acme/widgets" });
  // Both of its runs were stopped where they stood; the other repository's run was left alone.
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false]);
  expect(s.trackedRepositories()).toEqual(["acme/gadgets"]);
  expect(s.agentSessions().map((row) => row.key)).toEqual(["acme/gadgets:7:pr-body"]);
});

test("untracking a repository outside the Allowlist is a 404 that forgets nothing", async () => {
  const { store: s, handler } = app();

  const notTracked = await post(handler, "/api/untrack/acme/busy");
  const malformed = await post(handler, "/api/untrack/acme/busy%20name");

  expect(notTracked.status).toBe(404);
  expect(malformed.status).toBe(404);
  expect(s.trackedRepositories()).toEqual([]);
});

test("the untrack route is a POST, and a read of it untracks nothing", async () => {
  const { store: s, handler } = app();
  s.track("acme/busy");

  const read = await get(handler, "/api/untrack/acme/busy");

  expect(read.status).toBe(405);
  expect(read.headers.get("allow")).toBe("POST");
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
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

/* ---------- The Agent Panel's wiring: the page and the routes reach the module ---------- */

/**
 * The panel the handler builds, as a second one over the same store: the panel renders only from
 * the Item and its Threads, so the same store renders the same pair.
 */
const panelOf = (s: Store, clock: ReturnType<typeof fakeClock>) =>
  createAgentPanel({
    store: s,
    poller: fakePoller([]),
    agentRunner: fakeRunner(yields([])),
    clock,
    implementation: () => null,
    rexRunner: fakeRex({}).runner,
  });

test("an Item page carries the Agent button and the panel the module renders", async () => {
  const { store: s, handler, clock } = app();
  s.track("acme/busy");
  s.putItem("acme/busy", 7, ownPr("acme/busy", 7));

  const page = await (await get(handler, "/item/acme/busy/7")).text();
  const shown = panelOf(s, clock).parts(s.getItem("acme/busy", 7)!.value!);

  expect(page).toContain(String(shown.button));
  expect(page).toContain(String(shown.panel));
  // The page opens the way the panel says it should: folded here, with nothing said yet.
  expect(page).toContain(shown.folded ? `<div id="item-page" data-thread-folded>` : `<div id="item-page">`);
});

test("the panel's swap and the Thread's route answer through the handler", async () => {
  const { store: s, handler } = app();
  s.track("acme/app");
  s.putItem("acme/app", 5, detail("acme/app", 5));

  const swapped = (await (await get(handler, "/api/agent-panel/acme/app/5")).json()) as { button: string; panel: string; tokens: string };
  const thread = (await (await get(handler, "/api/thread/acme/app/5")).json()) as { repo: string; number: number; state: string };

  expect(Object.keys(swapped)).toEqual(["button", "panel", "tokens"]);
  // A reply may draw a colour pair the page had not drawn yet: the palette travels with the swap.
  expect(swapped.tokens).toBe(tokenStyles());
  expect(thread).toMatchObject({ repo: "acme/app", number: 5, state: "idle" });
});

/** One rule's declarations, as the stylesheet writes them. */
const styleRule = (selector: string): string => {
  const start = STYLES.indexOf(`\n${selector} {`);
  return STYLES.slice(start, STYLES.indexOf("}", start));
};

test("prose is 16px on a 1.5 line, the line height the coding standards name", () => {
  // CODING_STANDARDS.md, "Web layer": "Prose stays at 16px with 1.5 line height."
  expect(styleRule("body")).toContain("font: 16px/1.5 var(--sans)");
});

test("the shell is the reading column, and a list page or the Diff tab takes the width beside the rail", () => {
  // The prose tabs keep the 810px column: the owner dislikes long lines.
  expect(styleRule(".shell")).toContain("max-width: var(--shell)");
  // A list's titles are cut, and a Diff's rows wrap, while the window still has room: both take
  // the width they are given, the list a fluid column, the Diff every pixel beside the rail and an
  // open Agent Panel.
  expect(styleRule(`main.shell[data-shell="wide"]`)).toContain("max-width: var(--shell-wide)");
  expect(styleRule(`html[data-tab="diff"] main.shell`)).toContain("max-width: none");
  // A Split row keeps its line on one row, as a Stacked one does: the width beside the rail is all
  // the window has, and a line wrapped at half of it is what the wider table is for.
  expect(styleRule(".diff-split td.tx")).toContain("white-space: pre");
});

test("an unwrapped Split row scrolls inside its file's box, and not the page", () => {
  // A `display: table` box ignores `overflow`: the rows it keeps unwrapped widened the table, the
  // column and the document, and the page scrolled sideways with the header and the rail. Laid out
  // as a block, the table is the box `.diff` gives `overflow: auto`, and its rows still lay out as a
  // table, so the columns stay aligned and the long line scrolls inside the file.
  expect(styleRule(".diff")).toContain("overflow: auto");
  expect(styleRule(`html[data-diff-view="split"] .diff-split`)).toContain("display: block");
});

test("a Repo or Home row is one line, and only the narrow layout wraps it", () => {
  // The row's fixed columns — state icon, #n, author, updated time — take what the title leaves,
  // and above the rail's breakpoint the title is the one thing that gives, cut by its ellipsis.
  expect(styleRule(".pr-row")).not.toContain("flex-wrap");
  // Under that breakpoint there is no width left to give: the row breaks onto the next line.
  expect(STYLES).toContain("@media (max-width: 700px) { .pr-row { flex-wrap: wrap; } }");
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
  // The empty Thread and Home's empty block are the one shared empty state: dim, and centred both
  // ways in the area it stands in. The Thread's own rule is only the height it fills there.
  expect(styleRule(".empty-block")).toContain("justify-content: center");
  expect(styleRule(".empty-block")).toContain("align-items: center");
  expect(styleRule(".empty-block")).toContain("color: var(--muted)");
  expect(styleRule("#agent-panel .thread-empty")).toContain("height: 100%");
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
