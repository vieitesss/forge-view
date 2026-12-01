// Bundles the browser scripts once at startup; the server serves them from memory.

import { buildOverlay } from "../review/server.ts";

/** `app.js`, plus `feedback.js` in review mode. Returns each bundle by file name. */
export async function buildAssets(review: boolean): Promise<Map<string, string>> {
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
  const assets = new Map([["app.js", await output.text()]]);
  if (review) assets.set("feedback.js", await buildOverlay());
  return assets;
}
