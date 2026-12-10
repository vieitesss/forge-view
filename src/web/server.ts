// The web server's request handler: routes, the streamed Home page, and the hover-card data.
// It reads the store and asks the poller to refresh; the one GitHub call it makes is the check
// that Track needs before a repository may enter the Allowlist. A plain `(Request) => Response`
// so tests drive it without opening a port.

import { createGzip, constants } from "node:zlib";

import { systemClock, type Clock } from "../clock.ts";
import type { AgentRunner } from "../agent/index.ts";
import { RateLimited, unresolved, type BranchUpdateResult, type CopilotRequestResult, type GhRunner, type ItemDetail, type RepoItems } from "../github/index.ts";
import { coloured, warmHighlighter } from "../highlight.ts";
import { tokenStyles } from "./code.ts";
import { inkDiffs } from "./ink.ts";
import { homeSection, type HomeSection } from "../home.ts";
import type { Implementation, RexRunner } from "../implement/index.ts";
import { sendFeedback } from "../review/server.ts";
import type { Poller } from "../poller/index.ts";
import { parseItemRef, parseRepo } from "../repo-id.ts";
import { searchIndex } from "../search-index.ts";
import type { Cached, Store } from "../store/index.ts";
import { track, untrack, untrackLoss } from "../track.ts";
import { createAgentPanel } from "./agent-panel.ts";
import { HOME_TITLE, emptyMessage, homeContent, repoSection, skeletonSection } from "./home.ts";
import { graphData } from "./graph.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { ITEM_PARTS, itemPage, itemParts, itemSkeleton, itemStreamedParts, untrackedItem, type ItemPart } from "./item.ts";
import { STYLES_VERSION, page, pageEnd, repoShort, sectionChunk } from "./layout.ts";
import { repoPage, repoSkeleton, repoStreamedLists, untrackedRepo } from "./repo.ts";
import { sameOrigin } from "./same-origin.ts";
import { search } from "./search.ts";
import { STYLES } from "./styles.ts";

export interface AppDeps {
  store: Store;
  poller: Pick<Poller, "refreshRepo" | "refreshItem" | "status" | "backOff">;
  /** Built client bundles by file name, served under `/assets/`. */
  assets: Map<string, string>;
  /** Review mode: the feedback overlay script and its send route exist only when true. */
  review: boolean;
  /** The owner's GitHub login, for the sidebar; null until it lands, or when it never does. */
  login: () => string | null;
  /** Reads "ago" text against the same time the store stamps rows with. */
  clock?: Clock;
  /** Waits between reads while a queued branch update lands; injected so tests never wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Asks Copilot for a review; the one write, injected so tests never reach GitHub. */
  copilotReview: (repo: string, number: number) => Promise<CopilotRequestResult>;
  /** Merges a PR's base branch into it; the second write, injected so tests never reach GitHub. */
  updateBranch: (repo: string, number: number) => Promise<BranchUpdateResult>;
  /** Runs the one GitHub call Track makes; injected so tests never reach GitHub. */
  githubRunner: GhRunner;
  /** Runs the Agent Sessions' prompts through the SDK; injected so tests never reach it. */
  agentRunner: AgentRunner;
  /** Where a repository's Implementation would open, or null when it has nowhere to open. */
  implementation: (repo: string) => Implementation | null;
  /** Runs the rex CLI; injected so tests never reach the owner's Rex sessions. */
  rexRunner: RexRunner;
}

const HTML = { "content-type": "text/html; charset=utf-8" };

/** The one stylesheet, and the gzip of it: both constant, so both computed once at import. */
const STYLES_GZIP = Bun.gzipSync(STYLES);

/**
 * Whether the request takes gzip: it names it in `accept-encoding` and does not refuse it with
 * `q=0`. Bun.serve has no compression option, so a page's bytes are gzipped here.
 */
function acceptsGzip(request: Request): boolean {
  return (request.headers.get("accept-encoding") ?? "").split(",").some((part) => {
    const [encoding = "", ...params] = part.trim().toLowerCase().split(";");
    return encoding === "gzip" && !params.some((param) => /^q=0(\.0*)?$/.test(param.trim()));
  });
}

/** The ETag that names exactly the bytes a response carries. */
const etagOf = (body: string | Uint8Array): string => `"${Bun.hash(body).toString(36)}"`;

/** A page's headers: always a `vary`, because the body's encoding depends on the request. */
const pageHeaders = (gzip: boolean): Record<string, string> => ({
  ...HTML,
  vary: "accept-encoding",
  ...(gzip ? { "content-encoding": "gzip" } : {}),
});

const FONT_DIR = `${import.meta.dir}/fonts`;
const ICON_DIR = `${import.meta.dir}/static`;
/** The app icon at the paths the head links, by content type: the favicon, the SVG and the touch icon. */
const ICONS = new Map([
  ["favicon.ico", "image/x-icon"],
  ["icon.svg", "image/svg+xml"],
  ["apple-touch-icon.png", "image/png"],
]);

/**
 * How long the Update branch route waits for GitHub to land the merge the write only queued, and
 * how often it reads the Item while it waits: a few reads, ten seconds at the outside.
 */
const BRANCH_UPDATE_SETTLE_MS = 9 * 1000;

/** What `store.pin` refused a pin for, once `pinned` has gone through. */
type PinRefusal = Exclude<ReturnType<Store["pin"]>, "pinned">;

/** What a refused pin tells the owner. The route answers with the sentence itself, and the client
 * shows the body as it stands: the words live here and nowhere else. */
const PIN_REFUSED: Record<PinRefusal, string> = {
  untracked: "This is not a Tracked Repository",
  missing: "This Issue is not known yet",
  "not-an-issue": "Only an Issue can be pinned",
  closed: "A closed Issue cannot be pinned",
};
const BRANCH_UPDATE_READ_EVERY_MS = 2500;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A whole page as a Response: the one place SafeHtml becomes a string. */
const htmlResponse = (body: SafeHtml, request: Request, status = 200): Response => {
  const gzip = acceptsGzip(request);
  const markup = String(body);
  return new Response(gzip ? Bun.gzipSync(markup) : markup, { status, headers: pageHeaders(gzip) });
};

type SendSection = (name: string, payload: unknown) => void;

/**
 * The same bytes, gzipped, flushed after every write. Bun's `CompressionStream` holds a write's
 * output until its own buffer fills, which would hold a streamed page's sections back until the
 * page ended, so this is zlib with an explicit sync flush instead: a section leaves when it lands.
 *
 * A client that leaves cancels the source through the reader the pump holds: a `ReadableStream`
 * that reader has locked refuses `source.cancel()`, and that throw would end the process.
 */
export function gzipped(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const gzip = createGzip();
  const chunks: Uint8Array[] = [];
  let ended = false;
  /** Whether the client is gone: the pump stops reading and the gzip is already down. */
  let cancelled = false;
  let wake: (() => void) | null = null;
  const ready = (): void => {
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  gzip.on("data", (chunk: Uint8Array) => {
    chunks.push(chunk);
    ready();
  });
  for (const ending of ["end", "error"] as const) {
    gzip.on(ending, () => {
      ended = true;
      ready();
    });
  }
  /** The one holder of `source`: the pump reads through it, so cancel is the only other way in. */
  const reader = source.getReader();
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || cancelled) break;
        gzip.write(value);
        gzip.flush(constants.Z_SYNC_FLUSH);
      }
    } catch {
      // A source that fails has already sent its own words into the page: the stream ends here.
    } finally {
      // The last bytes still go out: only a cancel finds the gzip already torn down.
      if (!cancelled) gzip.end();
    }
  })();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (!chunks.length && !ended && !cancelled) await new Promise<void>((resolve) => (wake = resolve));
      if (cancelled) return;
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      cancelled = true;
      ready(); // a pull waiting on the gzip has nothing left to wait for
      void reader.cancel().catch(() => {});
      gzip.destroy();
    },
  });
}

/**
 * A page that paints at once: the shell and its skeletons go out immediately, then each
 * section as the poller's read finishes. A client that goes away leaves a closed stream, and
 * whatever the page was still rendering writes into it as a no-op: the page's work never
 * decides whether the process lives.
 */
function streamedPage(request: Request, shell: SafeHtml, end: SafeHtml, run: (send: SendSection) => Promise<void>): Response {
  const encoder = new TextEncoder();
  /** Whether the page may still write: false once it ended or the client cancelled. */
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string): void => {
        if (open) controller.enqueue(encoder.encode(chunk));
      };
      const send: SendSection = (name, payload) => write(String(sectionChunk(name, payload)));
      write(String(shell));
      try {
        await run(send);
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : String(error) });
      }
      if (!open) return;
      write(String(end));
      open = false;
      controller.close();
    },
    cancel() {
      open = false;
    },
  });
  const gzip = acceptsGzip(request);
  return new Response(gzip ? gzipped(stream) : stream, { headers: pageHeaders(gzip) });
}

export function createHandler(deps: AppDeps): (request: Request) => Promise<Response> {
  // The highlighter is built while the server starts listening, so the build overlaps the first
  // request's own work rather than starting inside it.
  warmHighlighter();
  const {
    store,
    poller,
    assets,
    review,
    login,
    clock = systemClock,
    sleep = defaultSleep,
    copilotReview,
    updateBranch,
    githubRunner,
    agentRunner,
    implementation,
    rexRunner,
  } = deps;

  // The Agent Panel module owns the Agent button, the Agent Panel and every agent route: it builds
  // the Threads and the Agent Sessions, so nothing here knows they exist.
  const panel = createAgentPanel({ store, poller, agentRunner, clock, implementation, rexRunner });

  // One id per running server: a tab that sees it change knows the server restarted and reloads.
  const bootId = crypto.randomUUID();

  /**
   * Each client bundle as it may go on the wire: the plain bytes, the gzip of them, and each one's
   * ETag. All computed once, because the bytes only change with the process.
   */
  const bundles = new Map(
    [...assets].map(([name, code]) => {
      const gzip = Bun.gzipSync(code);
      return [name, { code, gzip, codeEtag: etagOf(code), gzipEtag: etagOf(gzip) }];
    }),
  );

  const shell = (title: string, active: string, content: Child, wide = false): SafeHtml =>
    page({ title, repos: store.trackedRepositories(), login: login(), active, wide, content });

  const errorOf = (repo: string): string | null => poller.status().repos.find((status) => status.repo === repo)?.lastError ?? null;

  /** The body of a page nothing answers: the words, and the way Home. A page already on screen
   * receives it in place of its skeleton, so the same words come from one place. */
  const notFoundSection = (why: Child): SafeHtml => html`<h1>Not found</h1>${why}<p><a href="/">back home</a></p>`;

  /**
   * A page nothing answers, drawn in the page's own shell: the sidebar stays, the words say what was
   * not found, and the way Home is the one the error page draws. A 404, because nothing is there.
   */
  const missing = (request: Request, why: Child | null = null): Response =>
    htmlResponse(
      html`${shell("Not found", "", notFoundSection(why ?? html`<p>No page at ${new URL(request.url).pathname}</p>`))}${pageEnd(review)}`,
      request,
      404,
    );

  /**
   * This repository's Home section, read from the cache as it stands now; null when it has nothing
   * to show. src/home.ts decides what Home holds.
   */
  const sectionOf = (repo: string, listing: Cached<RepoItems> | null, now: number): { section: HomeSection; html: SafeHtml } | null => {
    const section = homeSection(store, repo, errorOf(repo), listing);
    return section === null ? null : { section, html: repoSection(section, now) };
  };

  /** Cache first: each repository renders from the store; the ones never fetched stream in. */
  function home(request: Request): Response {
    const tracked = store.trackedRepositories();
    const now = clock();
    const pending: string[] = [];
    let visible = 0;
    const sections = tracked.map((repo) => {
      const cached = store.getRepo(repo);
      if (!cached) {
        pending.push(repo);
        return skeletonSection(repo);
      }
      const shown = sectionOf(repo, cached, now);
      if (shown) visible++;
      return shown?.html ?? null;
    });
    const empty = pending.length || visible ? "" : emptyMessage(tracked.length);
    return streamedPage(request, shell(HOME_TITLE, "home", homeContent(sections, empty), true), pageEnd(review), async (send) => {
      await Promise.all(
        pending.map(async (repo) => {
          await poller.refreshRepo(repo);
          // The refresh is what tells the store an Issue closed, so the pins are read after it.
          const shown = sectionOf(repo, store.getRepo(repo), clock());
          if (shown) visible++;
          send("repo", { repo, html: shown?.html ?? "" });
        }),
      );
      if (pending.length && !visible) send("empty", { html: emptyMessage(tracked.length) });
    });
  }

  /**
   * An Item page: the tab it lands on from the cached detail, then the other tabs as sections;
   * then, if the poller's copy renders differently, the parts of the page that changed. An Item
   * gh does not have swaps the skeleton it streamed for the not-found section. A repository
   * outside the Allowlist is never fetched.
   */
  async function item(owner: string, name: string, rawNumber: string, request: Request): Promise<Response> {
    const display = `${owner}/${name}`;
    const ref = parseItemRef(owner, name, rawNumber);
    if (ref === null) return missing(request, html`<p>No Issue or PR #${rawNumber} in ${display}</p>`);
    const { repo, number } = ref;
    const title = `${repoShort(display)}#${number}`;
    if (!store.trackedRepositories().includes(repo)) {
      return htmlResponse(html`${shell(title, "", untrackedItem(display, number, `${display}#${number}`))}${pageEnd(review)}`, request);
    }

    /** The page as the store draws it now: its parts, and whether the Agent Panel opens folded. The
     * code it draws is read before it is drawn — one frame's worth per turn (`inkDiffs`), so a big
     * Diff never holds the event loop — and a language still loading is waited for (`coloured`), as a
     * page is drawn once, never plain and then coloured again by a script the browser does not run. */
    const pageOf = (detail: ItemDetail): Promise<{ parts: ItemPart[]; folded: boolean }> =>
      coloured(async () => {
        await inkDiffs(detail.files);
        const agent = panel.parts(detail);
        return {
          parts: await itemParts(detail, graphData(store, detail.item), login(), agent, store.isPinned(detail.item.repo, detail.item.number)),
          folded: agent.folded,
        };
      });
    const cached = store.getItem(repo, number);
    /** Reads the Item from GitHub as the stream does below; once, because the stream may ask after a
     * part it already sent, and a cold page's own read is the stream's. */
    let read = false;
    const readAhead = async (): Promise<void> => {
      if (read) return;
      read = true;
      const known = cached?.value.item.kind ?? store.itemSummary(repo, number)?.kind;
      // The kind is unknown for an Item never listed: try a PR, then an issue.
      for (const kind of known ? [known] : (["pr", "issue"] as const)) {
        await poller.refreshItem(repo, kind, number);
        if (store.getItem(repo, number)) break;
      }
    };
    const drawn = cached ? await pageOf(cached.value) : null;
    const content = drawn
      ? itemPage(drawn.parts, drawn.folded)
      : itemSkeleton(`${display}#${number}`, store.itemSummary(repo, number));
    // What a poll may swap: the parts that follow the Item's data, never the Agent Panel, which
    // keeps what the owner typed and the run it is in the middle of (it refreshes itself). Only a
    // page that arrived from nothing is given one.
    const swapped = drawn === null ? ITEM_PARTS : ITEM_PARTS.filter((part) => part !== "panel");
    return streamedPage(request, shell(title, repo, content), pageEnd(review), async (send) => {
      // The tabs the document left out follow at once, from the read it already made.
      for (const part of itemStreamedParts(drawn?.parts ?? [])) send("item", { part: part.part, html: String(part.html), tokens: tokenStyles() });
      await readAhead();
      const fresh = store.getItem(repo, number);
      if (!fresh) {
        // gh's "no such node" is not a read to retry: the section says what it looked for, in place
        // of the skeleton the page painted before the read. The status stays the 200 it went out
        // with, because the page started before the answer did. Any other failure streams its line.
        if (unresolved(errorOf(repo))) send("notfound", { html: String(notFoundSection(html`<p>No Issue or PR #${number} in ${display}</p>`)) });
        else send("error", { message: errorOf(repo) ?? "GitHub returned nothing for this Item" });
        return;
      }
      // What the page already shows, part by part, as its own read drew it. A poll that renders the
      // same page sends nothing: re-sending a part costs its graph, its open files and any focus
      // inside it, for markup that is the same. A page that arrived from nothing has nothing yet, so
      // the read's parts all land there, and the ones the skeleton guessed and the Item lacks go.
      const shown = drawn === null ? null : new Map(drawn.parts.map((part) => [part.part, String(part.html)]));
      const now = new Map((await pageOf(fresh.value)).parts.map((part) => [part.part, String(part.html)]));
      for (const part of swapped) {
        const html = now.get(part) ?? ""; // no markup: the Item has no such part, so its slot goes
        // A part the page has none of and the read has none of is the same page: an Issue draws no
        // Diff, so a poll of an unchanged one must not send the empty markup that would remove it.
        if (shown !== null && (shown.get(part) ?? "") === html) continue;
        send("item", { part, html, tokens: tokenStyles() });
      }
    });
  }

  /**
   * A Repo page: the cached listing at once, carrying the list the page lands on, then the other
   * three as sections; a repository never fetched shows skeletons and then streams its page in,
   * lists and all, like Home. A repository outside the Allowlist is never fetched.
   */
  function repo(owner: string, name: string, request: Request): Response {
    const display = `${owner}/${name}`;
    const id = parseRepo(display)?.id;
    if (id === undefined) return missing(request);
    if (!store.trackedRepositories().includes(id)) return htmlResponse(html`${shell(display, "", untrackedRepo(display))}${pageEnd(review)}`, request);

    /** Every list but the one the document carries: one section each, from the same cached read. */
    const sendLists = (send: SendSection, listing: Cached<RepoItems> | null): void => {
      for (const list of repoStreamedLists(listing, clock())) send("list", { repo: id, tab: list.tab, list: list.list, html: String(list.html) });
    };
    const cached = store.getRepo(id);
    const content = cached ? repoPage(id, cached, errorOf(id), clock()) : repoSkeleton(id);
    return streamedPage(request, shell(display, id, content, true), pageEnd(review), async (send) => {
      if (cached) return sendLists(send, cached);
      await poller.refreshRepo(id);
      const fetched = store.getRepo(id);
      send("repo", { repo: id, html: String(repoPage(id, fetched, errorOf(id), clock())) });
      sendLists(send, fetched);
    });
  }

  /** The hover card's data, from the cached listing or the cached Item: never a GitHub call. */
  function hoverItem(owner: string, name: string, rawNumber: string): Response {
    const ref = parseItemRef(owner, name, rawNumber);
    if (ref === null) return new Response("not found", { status: 404 });
    const item = store.itemSummary(ref.repo, ref.number);
    if (!item) return new Response("not found", { status: 404 });
    const { repo: itemRepo, number: itemNumber, kind, title, state, isDraft, author, body } = item;
    return Response.json({ repo: itemRepo, number: itemNumber, kind, title, state, isDraft, author, body });
  }

  /**
   * POST /api/copilot-review/<owner>/<name>/<n>: the one write in the app. A repository
   * outside the Allowlist is refused before anything is asked of GitHub, and a request that
   * went through refreshes what the click changed, so the pending state survives a reload.
   */
  async function requestCopilot(owner: string, name: string, rawNumber: string, request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    // Every request to this server is same-origin: another page's POST spends the owner's credits.
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const result = await copilotReview(ref.repo, ref.number);
    if (result.status !== "error") {
      // The Item's detail and its repository's listing both now say pending: refresh each, the
      // Item even though it was read a moment ago, because the click is what made it stale.
      void poller.refreshItem(ref.repo, "pr", ref.number, { force: true });
      void poller.refreshRepo(ref.repo);
    }
    return Response.json(result, { status: result.status === "error" ? 502 : 200 });
  }

  /**
   * Waits for an update GitHub only queued: the read right after the write still sees the old
   * head, so it reads the Item again until the PR is no longer behind its base, or the wait runs
   * out. Answers whether a read saw the update land.
   */
  async function settleBranchUpdate(repo: string, number: number): Promise<boolean> {
    const deadline = clock() + BRANCH_UPDATE_SETTLE_MS;
    for (;;) {
      await poller.refreshItem(repo, "pr", number, { force: true });
      // Not behind is what puts the button away: the page shows it for BEHIND and nothing else.
      if (store.getItem(repo, number)?.value.merge?.status !== "BEHIND") return true;
      if (clock() + BRANCH_UPDATE_READ_EVERY_MS >= deadline) return false;
      await sleep(BRANCH_UPDATE_READ_EVERY_MS);
    }
  }

  /**
   * POST /api/update-branch/<owner>/<name>/<n>: the app's second write, one click and no
   * question. Same guards as Copilot's — this origin, a Tracked Repository, an open PR — and a
   * click that went through waits for the queued merge to land, because the write made it stale.
   */
  async function requestBranchUpdate(owner: string, name: string, rawNumber: string, request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref || !store.trackedRepositories().includes(ref.repo)) return new Response("not found", { status: 404 });

    const item = store.itemSummary(ref.repo, ref.number);
    if (item?.kind !== "pr" || item.state !== "OPEN") return new Response("not found", { status: 404 });

    let result: BranchUpdateResult;
    try {
      result = await updateBranch(ref.repo, ref.number);
    } catch (error) {
      // A rate limit, or a `gh` that never reached GitHub: the client shows the words inline.
      if (error instanceof RateLimited) poller.backOff(error);
      result = { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (result.status === "updated") {
      // GitHub merges in the background, so the page must not reload onto the head it just left:
      // a wait that runs out answers `queued`, and the client says so instead of showing the button.
      const landed = await settleBranchUpdate(ref.repo, ref.number);
      if (!landed) return Response.json({ status: "queued" });
    }
    return Response.json(result, { status: { updated: 200, conflict: 409, forbidden: 403, error: 502 }[result.status] });
  }

  /**
   * POST /api/track/<owner>/<name>: the owner's way into the Allowlist from the web, from Search
   * or a repository's "not tracked" page. Same guards as the writes — this origin, POST — then
   * the one GitHub check Track makes. A repository the check finds is tracked under GitHub's
   * spelling and starts refreshing at once, so the page it goes to has something to show.
   */
  async function requestTrack(owner: string, name: string, request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const display = `${owner}/${name}`;
    if (parseRepo(display) === null) return new Response("not found", { status: 404 });

    const result = await track(store, display, githubRunner);
    if (result.status !== "tracked") return Response.json({ error: result.message }, { status: result.status === "not-found" ? 404 : 502 });
    // Not awaited: the page that asked goes to the repository now and its sections stream in.
    void poller.refreshRepo(result.repo);
    return Response.json({ repo: result.repo });
  }

  /**
   * POST /api/untrack/<owner>/<name>: the owner's way out of the Allowlist from the web, from the
   * repository's sidebar entry. Same guards as Track's. A repository with Agent Sessions or Pinned
   * Issues has more to lose than GitHub can give back, so the click is answered with the sentence
   * that says so and changes nothing until the client asks again with `?confirmed=1`. Then its runs
   * are stopped and everything Forge View held about it is forgotten (GLOSSARY.md, "Tracked
   * Repository").
   */
  function requestUntrack(owner: string, name: string, request: Request): Response {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const id = parseRepo(`${owner}/${name}`)?.id;
    if (id === undefined || !store.trackedRepositories().includes(id)) return new Response("not found", { status: 404 });

    // Both kinds of record are the app's own state, and the sentence counts them together: the
    // store keeps the pins, the panel its Agent Sessions.
    const lost = untrackLoss(store, id, panel.losesOnUntrack(id));
    if (lost !== null && new URL(request.url).searchParams.get("confirmed") !== "1") {
      return Response.json({ confirm: lost }, { status: 409 });
    }
    // Its running Agent Sessions end before it is forgotten: untracking means the work stops with it.
    untrack(store, id, (repo) => panel.stopRepo(repo));
    return Response.json({ repo: id });
  }

  /**
   * POST /api/pin/<owner>/<name>/<n> pins an open Issue; DELETE on the same path unpins it. Both
   * change the owner's own state, so both take the writes' guards: this origin, a Tracked
   * Repository, and an Item the cache knows. Pinning an existing pin, or unpinning a missing one,
   * is still a success.
   */
  function requestPin(owner: string, name: string, rawNumber: string, request: Request): Response {
    if (request.method !== "POST" && request.method !== "DELETE") {
      return new Response("method not allowed", { status: 405, headers: { allow: "POST, DELETE" } });
    }
    if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });

    const ref = parseItemRef(owner, name, rawNumber);
    if (!ref) return new Response("not found", { status: 404 });
    if (request.method === "DELETE") {
      // The store makes the Allowlist check itself: false is a repository outside it, a 404 like a pin's.
      return new Response(null, { status: store.unpin(ref.repo, ref.number) ? 204 : 404 });
    }

    // The store answers what the pin was refused for: a missing repository or Item is a 404, an
    // Item it will not pin — a PR, a closed Issue — is a 409. Either says so in the owner's words.
    const outcome = store.pin(ref.repo, ref.number);
    if (outcome === "pinned") return new Response(null, { status: 204 });
    return new Response(PIN_REFUSED[outcome], { status: outcome === "untracked" || outcome === "missing" ? 404 : 409 });
  }

  /**
   * The one stylesheet, which layout.ts links under the stylesheet's content hash: a request for
   * that URL is cached forever, any other revalidates.
   */
  function stylesheet(url: URL, request: Request): Response {
    const hashed = url.searchParams.get("v") === STYLES_VERSION;
    const gzip = acceptsGzip(request);
    const etag = etagOf(gzip ? STYLES_GZIP : STYLES);
    const headers = {
      "content-type": "text/css; charset=utf-8",
      "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      etag,
      vary: "accept-encoding",
      ...(gzip ? { "content-encoding": "gzip" } : {}),
    };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(gzip ? STYLES_GZIP : STYLES, { headers });
  }

  async function font(file: string): Promise<Response> {
    if (!/^[A-Za-z0-9._-]+\.(woff2|txt)$/.test(file)) return new Response("no such font", { status: 404 });
    const path = Bun.file(`${FONT_DIR}/${file}`);
    if (!(await path.exists())) return new Response("no such font", { status: 404 });
    const type = file.endsWith(".woff2") ? "font/woff2" : "text/plain; charset=utf-8";
    // A day, and immutable within it: the faces only change with a release, and a page load must not
    // re-ask for 185 KB of them.
    return new Response(path, { headers: { "content-type": type, "cache-control": "public, max-age=86400, immutable" } });
  }

  async function icon(file: string): Promise<Response> {
    const type = ICONS.get(file);
    if (!type) return new Response("not found", { status: 404 });
    const path = Bun.file(`${ICON_DIR}/${file}`);
    if (!(await path.exists())) return new Response("not found", { status: 404 });
    return new Response(path, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } });
  }

  return async (request) => {
    const url = new URL(request.url);
    const { pathname } = url;
    const readOnly = request.method === "GET" || request.method === "HEAD";
    /** Page, API and asset routes are read-only: any other method is refused with the ones allowed. */
    const get = (route: () => Response | Promise<Response>): Response | Promise<Response> =>
      readOnly ? route() : new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });

    try {
      let parts: string[];
      try {
        parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
      } catch {
        return new Response("not found", { status: 404 }); // malformed percent-encoding names no route
      }
      const [head, a, b, c] = parts;
      // The Agent Panel owns every agent route: it answers the four prefixes it carries and says
      // null for anything else, which the routes below answer as usual.
      const agent = await panel.route(request, parts);
      if (agent) return agent;
      if (pathname === "/") return get(() => home(request));
      if (head === "api" && a === "boot" && parts.length === 2) return get(() => Response.json({ bootId }));
      if (head === "repo" && a && b && parts.length === 3) return get(() => repo(a, b, request));
      if (head === "item" && a && b && c && parts.length === 4) return get(() => item(a, b, c, request));
      if (head === "api" && a === "item" && b && c && parts.length === 5 && parts[4]) return get(() => hoverItem(b, c, parts[4]!));
      if (head === "api" && a === "search" && parts.length === 2) {
        const query = new URL(request.url).searchParams.get("q") ?? "";
        return get(() => Response.json(search(searchIndex(store), query)));
      }
      if (head === "api" && a === "copilot-review" && b && c && parts[4] && parts.length === 5) {
        return await requestCopilot(b, c, parts[4], request);
      }
      if (head === "api" && a === "update-branch" && b && c && parts[4] && parts.length === 5) {
        return await requestBranchUpdate(b, c, parts[4], request);
      }
      if (head === "api" && a === "track" && b && c && parts.length === 4) {
        return await requestTrack(b, c, request);
      }
      if (head === "api" && a === "untrack" && b && c && parts.length === 4) {
        return requestUntrack(b, c, request);
      }
      if (head === "api" && a === "pin" && b && c && parts[4] && parts.length === 5) {
        return requestPin(b, c, parts[4]!, request);
      }
      if (review && pathname === "/api/feedback/send") {
        if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
        if (!sameOrigin(request)) return new Response("forbidden", { status: 403 });
        return await sendFeedback(request, clock);
      }
      if (head === "assets" && a === "styles.css" && parts.length === 2) return get(() => stylesheet(url, request));
      if (head === "assets" && a && parts.length === 2) {
        return get(() => {
          const bundle = bundles.get(a);
          if (!bundle) return new Response("no such asset", { status: 404 });
          // The bundle only changes with a restart: the browser revalidates each page load and
          // a 304 keeps its cached (and already compiled) copy. The ETag names the bytes sent,
          // so the gzip and the plain copy do not answer for each other.
          const gzip = acceptsGzip(request);
          const headers = {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-cache",
            etag: gzip ? bundle.gzipEtag : bundle.codeEtag,
            vary: "accept-encoding",
            ...(gzip ? { "content-encoding": "gzip" } : {}),
          };
          if (request.headers.get("if-none-match") === headers.etag) return new Response(null, { status: 304, headers });
          return new Response(gzip ? bundle.gzip : bundle.code, { headers });
        });
      }
      if (head === "fonts" && a && parts.length === 2) return await get(() => font(a));
      if (parts.length === 1 && head && ICONS.has(head)) return await get(() => icon(head));
      // A path under /api is a program's: its 404 is the text one. A page's is a page.
      if (head === "api") return new Response("not found", { status: 404 });
      return missing(request);
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : String(error);
      const body = html`<h1>Forge View hit an error</h1><pre class="muted">${message}</pre><p><a href="/">back home</a></p>`;
      return htmlResponse(html`${shell("Error", "", body)}${pageEnd(review)}`, request, 500);
    }
  };
}
