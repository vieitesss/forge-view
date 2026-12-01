// Forge View M1 (Viewer) THROWAWAY PROTOTYPE. Not production code.
//
//   bun prototype/m1/server.ts        (PORT env, default 4747, bound to 127.0.0.1)
//
// Screens: /            home (In-flight PRs streamed per Tracked Repository)
//          /repo/:o/:r  repo page (lists, Relation Graph for that repository)
//          /item/:o/:r/:number  Item page (PR or Issue)

import { buildOverlay, sendFeedback } from "../feedback/server.ts";
import { TRACKED_REPOS } from "./src/config.ts";
import { itemDetail, itemSummary, repoGraph, repoSnapshot } from "./src/data.ts";
import type { GraphData } from "./src/domain.ts";
import { viewerLogin } from "./src/gh.ts";
import { esc } from "./src/html.ts";
import { homePage, itemPage, repoPage } from "./src/pages.ts";

const HTML = { "content-type": "text/html; charset=utf-8" };

const assets = new Map<string, string>();
const bundleSizes: Record<string, number> = {};

async function buildClient(): Promise<void> {
  for (const name of ["app", "graph-cytoscape", "graph-d3"]) {
    const built = await Bun.build({
      entrypoints: [`${import.meta.dir}/client/${name}.ts`],
      target: "browser",
      format: "esm",
      minify: true,
    });
    const output = built.outputs[0];
    if (!built.success || !output) throw new Error(`client build failed for ${name}: ${built.logs.join("\n")}`);
    const code = await output.text();
    assets.set(`${name}.js`, code);
    bundleSizes[name] = code.length;
  }
  assets.set("feedback.js", await buildOverlay());
  console.log("client bundles:", bundleSizes);
}

function html(body: string): Response {
  return new Response(body, { headers: HTML });
}

function failure(error: unknown): Response {
  return html(
    `<!doctype html><meta charset="utf-8"><body style="background:#0f1115;color:#d9e0ea;font:13px ui-sans-serif;padding:24px">
     <h1>Forge View prototype hit an error</h1>
     <pre style="white-space:pre-wrap;color:#f0887a">${esc(error instanceof Error ? (error.stack ?? error.message) : String(error))}</pre>
     <p><a style="color:#5aa9e6" href="/">back home</a></p></body>`,
  );
}

/** Home renders at once, then each Tracked Repository arrives as its own SSE event. */
function streamHome(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      await Promise.all(
        TRACKED_REPOS.map(async (repo) => {
          try {
            send("repo", await repoSnapshot(repo));
          } catch (error) {
            send("repo", { repo, error: error instanceof Error ? error.message : String(error) });
          }
        }),
      );
      send("done", {});
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

async function itemResponse(owner: string, repo: string, rawNumber: string | undefined): Promise<Response> {
  const number = Number(rawNumber);
  if (!Number.isInteger(number) || number <= 0) return new Response("bad number", { status: 400 });
  const full = `${owner}/${repo}`;
  const summary = await itemSummary(full, number);
  if (!summary) return new Response(`${full}#${number} not found`, { status: 404 });
  return html(itemPage(await viewerLogin(), await itemDetail(full, number, summary.kind)));
}

async function repoResponse(owner: string, repo: string): Promise<Response> {
  const full = `${owner}/${repo}`;
  const [snapshot, graph] = await Promise.all([
    repoSnapshot(full),
    repoGraph(full).catch<GraphData>(() => ({ nodes: [], edges: [] })),
  ]);
  return html(repoPage(owner, snapshot, snapshot.error ? { nodes: [], edges: [] } : graph));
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
    "/": () => html(homePage(owner)),
    "/repo/:owner/:repo": (req) => repoResponse(req.params.owner, req.params.repo),
    "/item/:owner/:repo/:number": async (req) => itemResponse(req.params.owner, req.params.repo, req.params.number),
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
