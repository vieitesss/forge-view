// Server half of the prototype review overlay. Self-contained: one route handler plus the
// overlay bundle. A prototype wires it in three lines:
//
//   import { buildOverlay, sendFeedback } from "../feedback/server.ts";
//   assets.set("feedback.js", await buildOverlay());          // served next to the page bundles
//   "/api/feedback/send": (request) => sendFeedback(request), // Bun.serve routes
//
// Environment:
//   FEEDBACK_DIR  folder that receives feedback-<ISO timestamp>/ folders
//   FEEDBACK_TO   recado recipient the folder is announced to
//
// Each send writes feedback.md plus region-<n>.png, then announces the absolute path of
// feedback.md with `recado send`.

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Clock } from "../clock.ts";
import type { FeedbackPayload, GeneralFeedback, PageFeedback, Rect, RegionFeedback } from "./types.ts";

/** Bundle the overlay for the browser; the caller serves it as /assets/feedback.js. */
export async function buildOverlay(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [`${import.meta.dir}/overlay.ts`],
    target: "browser",
    format: "esm",
    minify: true,
  });
  const output = built.outputs[0];
  if (!built.success || !output) throw new Error(`feedback overlay build failed: ${built.logs.join("\n")}`);
  return output.text();
}

/** POST /api/feedback/send: write the folder, then announce it with recado. */
export async function sendFeedback(request: Request, clock: Clock): Promise<Response> {
  const dir = process.env.FEEDBACK_DIR?.trim();
  const to = process.env.FEEDBACK_TO?.trim();
  if (!dir || !to) {
    return json(
      {
        error:
          "Feedback is not configured on the server: set FEEDBACK_DIR (folder for feedback-<timestamp>/) and FEEDBACK_TO (recado recipient), then restart the server.",
      },
      500,
    );
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  const payload = normalize(raw);

  const sentAt = new Date(clock());
  const folder = join(resolve(dir), `feedback-${fileStamp(sentAt)}`);
  await mkdir(folder, { recursive: true });

  for (const [index, region] of payload.regions.entries()) {
    if (!region.image) continue;
    await Bun.write(join(folder, `region-${index + 1}.png`), Buffer.from(region.image, "base64"));
  }

  const markdownPath = join(folder, "feedback.md");
  await Bun.write(markdownPath, markdown(payload, sentAt));

  const message = `${payload.regions.length} region + ${payload.pages.length} page + ${payload.general.length} general comments ${markdownPath}`;
  try {
    const child = Bun.spawn(["recado", "send", to, "--kind", "message", message], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await child.exited;
    if (code !== 0) {
      const stderr = (await new Response(child.stderr).text()).trim();
      return json({ error: `recado send exited ${code}: ${stderr || "no output"}`, dir: folder }, 502);
    }
  } catch (error) {
    return json({ error: `could not run recado: ${error instanceof Error ? error.message : String(error)}`, dir: folder }, 502);
  }

  return json({
    ok: true,
    dir: folder,
    regions: payload.regions.length,
    pages: payload.pages.length,
    general: payload.general.length,
  });
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** `2026-12-01T09:41:22.512Z` with colons (illegal on Windows, confusing in Finder) replaced. */
function fileStamp(date: Date): string {
  return date.toISOString().replace(/:/g, "-");
}

const asString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const asNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0);

function asRect(value: unknown): Rect {
  const rect = (value ?? {}) as Partial<Rect>;
  return { x: asNumber(rect.x), y: asNumber(rect.y), width: asNumber(rect.width), height: asNumber(rect.height) };
}

function normalizeRegion(value: unknown): RegionFeedback {
  const region = (value ?? {}) as Partial<RegionFeedback>;
  const viewport = (region.viewport ?? {}) as Partial<RegionFeedback["viewport"]>;
  const selectors = Array.isArray(region.selectors) ? region.selectors.map(asString).filter(Boolean) : [];
  const image = typeof region.image === "string" ? region.image.replace(/^data:image\/png;base64,/, "") : "";
  return {
    url: asString(region.url),
    viewport: { width: asNumber(viewport.width), height: asNumber(viewport.height) },
    rect: asRect(region.rect),
    text: asString(region.text).slice(0, 4096),
    selectors: selectors.slice(0, 8),
    comment: asString(region.comment),
    image: image || null,
  };
}

function normalizePage(value: unknown): PageFeedback {
  const page = (value ?? {}) as Partial<PageFeedback>;
  return { url: asString(page.url), comment: asString(page.comment) };
}

function normalizeGeneral(value: unknown): GeneralFeedback {
  const general = (value ?? {}) as Partial<GeneralFeedback>;
  return { url: asString(general.url), comment: asString(general.comment) };
}

function normalize(raw: unknown): FeedbackPayload {
  const input = (raw ?? {}) as { regions?: unknown; pages?: unknown; general?: unknown };
  const regions: unknown[] = Array.isArray(input.regions) ? input.regions : [];
  const pages: unknown[] = Array.isArray(input.pages) ? input.pages : [];
  const general: unknown[] = Array.isArray(input.general) ? input.general : [];
  return {
    regions: regions.map(normalizeRegion),
    pages: pages.map(normalizePage),
    general: general.map(normalizeGeneral),
  };
}

function markdown(payload: FeedbackPayload, sentAt: Date): string {
  const lines: string[] = [
    `# Prototype feedback — ${sentAt.toISOString()}`,
    "",
    `- Sent: ${sentAt.toISOString()}`,
    `- ${payload.regions.length} region + ${payload.pages.length} page + ${payload.general.length} general comments`,
    "",
  ];

  if (payload.pages.length) {
    lines.push("## Page comments", "");
    payload.pages.forEach((entry, index) => {
      lines.push(
        `### Page ${index + 1}`,
        "",
        `- Page: ${entry.url || "(unknown)"}`,
        "",
        entry.comment || "_(no text)_",
        "",
      );
    });
  }

  if (payload.general.length) {
    lines.push("## General comments", "");
    payload.general.forEach((entry, index) => {
      lines.push(`### General ${index + 1}`, "", `- Page: ${entry.url || "(unknown)"}`, "", entry.comment || "_(no text)_", "");
    });
  }

  payload.regions.forEach((region, index) => {
    const number = index + 1;
    lines.push(`## Region ${number}`, "");
    lines.push(`- URL: ${region.url || "(unknown)"}`);
    lines.push(`- Viewport: ${region.viewport.width}×${region.viewport.height}`);
    lines.push(`- Rect (page px): x=${region.rect.x} y=${region.rect.y} w=${region.rect.width} h=${region.rect.height}`);
    if (region.selectors.length) lines.push(`- CSS path: ${region.selectors.map((selector) => `\`${selector}\``).join(", ")}`);
    lines.push("", "Captured text:", "");
    lines.push(region.text ? `> ${region.text.replace(/\s+/g, " ")}` : "_none_", "");
    lines.push("Comment:", "", region.comment || "_(no text)_", "");
    lines.push(`Image: ${region.image ? `region-${number}.png` : "_no screen capture_"}`, "");
  });

  return lines.join("\n");
}
