// Forge View M1 (Viewer) THROWAWAY PROTOTYPE. Not production code.
//
//   bun prototype/m1/server.ts        (PORT env, default 4747, bound to 127.0.0.1)
//
// Screens: /            home (In-flight PRs streamed per Tracked Repository)
//          /repo/:o/:r  repo page (shell first, then its lists)
//          /item/:o/:r/:number  Item page (shell first, then one section per read)

import { buildOverlay, sendFeedback } from "../feedback/server.ts";
import { TRACKED_REPOS } from "./src/config.ts";
import { itemCore, itemFiles, itemSummary, peekItem, repoSnapshot } from "./src/data.ts";
import { viewerLogin } from "./src/gh.ts";
import { esc, PAGE_END, page, repoShort, sectionChunk } from "./src/html.ts";
import {
  bodySection,
  checksSection,
  commentsSection,
  diffHeading,
  homeContent,
  incomingSection,
  itemContent,
  itemGraph,
  itemHead,
  linksSection,
  repoContent,
  repoLists,
  repoMeta,
  threadsSection,
} from "./src/pages.ts";

const HTML = { "content-type": "text/html; charset=utf-8" };
const SSE = { "content-type": "text/event-stream", "cache-control": "no-cache" };

const assets = new Map<string, string>();
const bundleSizes: Record<string, number> = {};

async function buildClient(): Promise<void> {
  const built = await Bun.build({
    entrypoints: [`${import.meta.dir}/client/app.ts`],
    target: "browser",
    // A classic script: it must run while the document is still streaming, so that each
    // section can replace its skeleton as it arrives.
    format: "iife",
    minify: true,
  });
  const output = built.outputs[0];
  if (!built.success || !output) throw new Error(`client build failed: ${built.logs.join("\n")}`);
  const code = await output.text();
  assets.set("app.js", code);
  bundleSizes["app"] = code.length;
  assets.set("feedback.js", await buildOverlay());
  console.log("client bundles:", bundleSizes);
}

function html(body: string): Response {
  return new Response(body, { headers: HTML });
}

function failure(error: unknown): Response {
  return html(
    `<!doctype html><meta charset="utf-8"><body style="background:#0f1115;color:#d9e0ea;font:16px ui-sans-serif;padding:24px">
     <h1>Forge View prototype hit an error</h1>
     <pre style="white-space:pre-wrap;color:#f0887a">${esc(error instanceof Error ? (error.stack ?? error.message) : String(error))}</pre>
     <p><a style="color:#5aa9e6" href="/">back home</a></p></body>`,
  );
}

type SendSection = (name: string, payload: unknown) => void;

/**
 * A page that paints at once: the shell and its skeletons go out immediately, then each
 * section as its GitHub read finishes.
 */
function streamedPage(shell: string, run: (send: SendSection) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const started = performance.now();
      let last = started;
      const sendSection: SendSection = (name, payload) => {
        controller.enqueue(encoder.encode(sectionChunk(name, payload)));
        const now = performance.now();
        console.log(`  ${name} +${Math.round(now - started)} ms (${Math.round(now - last)} ms)`);
        last = now;
      };
      controller.enqueue(encoder.encode(shell));
      try {
        await run(sendSection);
      } catch (error) {
        sendSection("error", { message: error instanceof Error ? error.message : String(error) });
      }
      controller.enqueue(encoder.encode(PAGE_END));
      controller.close();
    },
  });
  return new Response(stream, { headers: HTML });
}

/** Home renders at once, then each Tracked Repository arrives as its own SSE event. */
function streamHome(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (data: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      await Promise.all(
        TRACKED_REPOS.map(async (repo) => {
          try {
            send({ section: "repo", snapshot: await repoSnapshot(repo) });
          } catch (error) {
            send({ section: "repo", snapshot: { repo, error: error instanceof Error ? error.message : String(error) } });
          }
        }),
      );
      send({ section: "done" });
      controller.close();
    },
  });
  return new Response(stream, { headers: SSE });
}

/** The Item page: shell with the title from cache if any, then one section per read. */
function itemResponse(owner: string, repo: string, rawNumber: string | undefined): Response {
  const number = Number(rawNumber);
  if (!Number.isInteger(number) || number <= 0) return new Response("bad number", { status: 400 });
  const full = `${owner}/${repo}`;
  const shell = page({ title: `${repoShort(repo)}#${number}`, owner, active: full, content: itemContent(full, number, peekItem(full, number)) });
  return streamedPage(shell, async (send) => {
    const summary = await itemSummary(full, number);
    if (!summary) {
      send("error", { message: `${full}#${number} not found, or not visible to this token` });
      return;
    }
    send("head", { kind: summary.kind, title: summary.title, html: itemHead(summary).html });
    const core = await itemCore(full, number, summary.kind);
    send("links", linksSection(core.links));
    if (core.checks) send("checks", checksSection(core.checks));
    if (core.incoming.length) send("incoming", incomingSection(core.incoming));
    else send("incoming", { remove: true });
    send("graph", { graph: itemGraph(core) });
    await Promise.all([
      bodySection(core).then((html) => send("body", { html })),
      commentsSection(core).then((part) => send("comments", part)),
      summary.kind === "pr" && core.reviewThreads.length
        ? threadsSection(core).then((part) => send("threads", part))
        : Promise.resolve(send("threads", { remove: true })),
      summary.kind === "pr"
        ? itemFiles(full, number).then((files) => send("diff", { files, heading: diffHeading(files) }))
        : Promise.resolve(send("diff", { remove: true })),
    ]);
  });
}

/** The Repo page: shell with the repository name, then its lists. */
function repoResponse(owner: string, repo: string): Response {
  const full = `${owner}/${repo}`;
  const shell = page({ title: repoShort(full), owner, active: full, content: repoContent(full) });
  return streamedPage(shell, async (send) => {
    const snapshot = await repoSnapshot(full);
    send("meta", repoMeta(snapshot));
    for (const [section, part] of Object.entries(repoLists(snapshot))) send(section, part);
    if (snapshot.error) send("error", { message: snapshot.error });
  });
}

const port = Number(process.env.PORT ?? 4747);
await buildClient();
const owner = await viewerLogin();
console.log(`gh login: ${owner}`);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  // Cold repo pages read several hundred Item bodies through `gh`, well past the 10 s default.
  idleTimeout: 60,
  routes: {
    "/": () => html(page({ title: "In-flight PRs", owner, active: "home", content: homeContent() }) + PAGE_END),
    "/repo/:owner/:repo": (req) => repoResponse(req.params.owner, req.params.repo),
    "/item/:owner/:repo/:number": (req) => itemResponse(req.params.owner, req.params.repo, req.params.number),
    "/api/item/:owner/:repo/:number": async (req) => {
      const number = Number(req.params.number);
      if (!Number.isInteger(number) || number <= 0) return new Response("bad number", { status: 400 });
      const summary = await itemSummary(`${req.params.owner}/${req.params.repo}`, number);
      return summary ? Response.json(summary) : new Response("not found", { status: 404 });
    },
    "/api/stream/home": () => streamHome(),
    "/api/feedback/send": (req) => sendFeedback(req),
    "/assets/:file": (req) => {
      const code = assets.get(req.params.file);
      if (!code) return new Response("no such asset", { status: 404 });
      return new Response(code, { headers: { "content-type": "text/javascript; charset=utf-8" } });
    },
    // Self-hosted fonts: Geist for the interface, Helix Mono for code and diffs.
    "/fonts/:file": async (req) => {
      const file = req.params.file;
      if (!/^[A-Za-z0-9._-]+\.(woff2|txt)$/.test(file)) return new Response("no such font", { status: 404 });
      const path = Bun.file(`${import.meta.dir}/fonts/${file}`);
      if (!(await path.exists())) return new Response("no such font", { status: 404 });
      const type = file.endsWith(".woff2") ? "font/woff2" : "text/plain; charset=utf-8";
      return new Response(path, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } });
    },
  },
  fetch() {
    return new Response("not found", { status: 404 });
  },
  error(error) {
    return failure(error);
  },
});

console.log(`Forge View M1 prototype on http://127.0.0.1:${server.port}  (Tracked Repositories: ${TRACKED_REPOS.length})`);
console.log(`  home  http://127.0.0.1:${server.port}/`);
console.log(`  repo  http://127.0.0.1:${server.port}/repo/${TRACKED_REPOS[0]}`);
console.log(`  item  open any Item from a list`);
