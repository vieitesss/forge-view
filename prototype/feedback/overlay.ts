// Review overlay for the Forge View prototypes. Throwaway tooling, no dependencies.
//
// Served as /assets/feedback.js on every page. In review mode:
//   - drag a rectangle over the page to comment on that region (numbered marker, edit, delete),
//   - the "General" tab takes free-text comments about the whole prototype,
//   - "Send all" POSTs everything to /api/feedback/send.
//
// Comments live in localStorage until they are sent, so they survive navigation.

import type { FeedbackPayload, GeneralFeedback, Rect, RegionFeedback } from "./types.ts";

const ROOT_ID = "fv-root";
const STORE_KEY = "forge.feedback.v1";
const MAX_TEXT = 1024;
const MAX_PNG_WIDTH = 900;
const MIN_DRAG = 8;

interface StoredRegion extends RegionFeedback {
  id: string;
}
interface StoredGeneral extends GeneralFeedback {
  id: string;
}
interface Store {
  regions: StoredRegion[];
  general: StoredGeneral[];
}

const emptyStore = (): Store => ({ regions: [], general: [] });

let store: Store = loadStore();
let review = false;
let stream: MediaStream | null = null;
let drag: { x: number; y: number } | null = null;
let editing: { id: string | null; rect: Rect } | null = null;
let dom: Dom;
let scrollQueued = false;

interface Dom {
  root: HTMLDivElement;
  toggle: HTMLButtonElement;
  panel: HTMLDivElement;
  count: HTMLSpanElement;
  close: HTMLButtonElement;
  tabRegions: HTMLButtonElement;
  tabGeneral: HTMLButtonElement;
  bodyRegions: HTMLDivElement;
  bodyGeneral: HTMLDivElement;
  regionList: HTMLDivElement;
  generalInput: HTMLTextAreaElement;
  generalAdd: HTMLButtonElement;
  generalList: HTMLDivElement;
  status: HTMLDivElement;
  send: HTMLButtonElement;
  markers: HTMLDivElement;
  draw: HTMLDivElement;
  marquee: HTMLDivElement;
  box: HTMLDivElement;
  boxInput: HTMLTextAreaElement;
  boxSave: HTMLButtonElement;
  boxDelete: HTMLButtonElement;
  boxCancel: HTMLButtonElement;
}

const CSS = `
#${ROOT_ID} { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; color-scheme: dark;
  font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, sans-serif; color: #d9e0ea; }
#${ROOT_ID} * { box-sizing: border-box; }
#${ROOT_ID} button { font: inherit; cursor: pointer; background: #1b2431; color: #d9e0ea;
  border: 1px solid #33405a; border-radius: 6px; padding: 4px 9px; }
#${ROOT_ID} button:hover { border-color: #5c9bff; }
#${ROOT_ID} button:disabled { opacity: .5; cursor: default; }
.fv-toggle { position: absolute; right: 14px; bottom: 14px; z-index: 3; pointer-events: auto;
  border-radius: 999px !important; padding: 6px 13px !important; box-shadow: 0 6px 20px #0009; }
.fv-toggle.on { background: #2f6fdd !important; border-color: #5c9bff !important; color: #fff; }
.fv-draw { position: fixed; inset: 0; z-index: 0; cursor: crosshair; user-select: none; touch-action: none;
  pointer-events: auto; }
.fv-marquee { position: absolute; border: 1px dashed #5c9bff; background: #5c9bff26; pointer-events: none; }
.fv-markers { position: fixed; inset: 0; z-index: 1; pointer-events: none; }
.fv-marker { position: absolute; border: 2px solid #5c9bff; background: #5c9bff1f; border-radius: 4px;
  pointer-events: auto; cursor: pointer; }
.fv-marker:hover { background: #5c9bff33; }
.fv-num { position: absolute; left: -2px; top: -19px; border-radius: 999px; padding: 1px 6px;
  background: #2f6fdd; color: #fff; font-weight: 600; font-size: 11px; }
.fv-panel { position: absolute; top: 12px; right: 12px; bottom: 62px; width: 330px; z-index: 3;
  display: flex; flex-direction: column; gap: 8px; padding: 10px; pointer-events: auto;
  background: #10151d; border: 1px solid #2a3444; border-radius: 10px; box-shadow: 0 20px 48px #000b; }
.fv-head { display: flex; align-items: center; gap: 8px; }
.fv-head strong { font-size: 13px; }
.fv-count { margin-right: auto; color: #8a97a8; }
.fv-x { padding: 0 7px !important; font-size: 15px !important; line-height: 20px; }
.fv-tabs { display: flex; gap: 4px; }
.fv-tabs button { flex: 1; color: #8a97a8; }
.fv-tabs button.on { color: #fff; border-color: #5c9bff; background: #22303f; }
.fv-body { flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 6px; }
.fv-hint, .fv-empty { margin: 0; color: #7f8c9d; }
.fv-input { width: 100%; min-height: 64px; resize: vertical; background: #0b1016; color: #d9e0ea;
  border: 1px solid #33405a; border-radius: 6px; padding: 6px; font: inherit; }
.fv-item { display: flex; flex-direction: column; gap: 3px; padding-top: 6px; border-top: 1px solid #212b38; }
.fv-item-head { display: flex; gap: 6px; align-items: baseline; }
.fv-label { color: #5c9bff; font-weight: 600; }
.fv-url { color: #7f8c9d; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fv-item-text { white-space: pre-wrap; word-break: break-word; }
.fv-item-actions { display: flex; gap: 4px; }
.fv-foot { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid #212b38; }
.fv-status { min-height: 15px; color: #8a97a8; word-break: break-word; }
.fv-status[data-kind="ok"] { color: #7fdca0; }
.fv-status[data-kind="bad"] { color: #f0887a; }
.fv-status[data-kind="warn"] { color: #e8c07a; }
.fv-send { align-self: flex-start; background: #2f6fdd !important; border-color: #5c9bff !important; color: #fff !important; }
.fv-box { position: fixed; width: 300px; z-index: 4; display: flex; flex-direction: column; gap: 6px;
  padding: 8px; pointer-events: auto; background: #10151d; border: 1px solid #33405a;
  border-radius: 8px; box-shadow: 0 14px 36px #000b; }
.fv-box-row { display: flex; gap: 4px; }
.fv-draw[hidden], .fv-markers[hidden], .fv-marquee[hidden], .fv-panel[hidden], .fv-body[hidden], .fv-box[hidden] { display: none !important; }
`;

const TEMPLATE = `
<button class="fv-toggle" data-fv="toggle" type="button" title="Comment on this prototype">Review</button>
<div class="fv-draw" data-fv="draw" hidden><div class="fv-marquee" data-fv="marquee" hidden></div></div>
<div class="fv-markers" data-fv="markers" hidden></div>
<div class="fv-panel" data-fv="panel" hidden>
  <div class="fv-head">
    <strong>Review</strong>
    <span class="fv-count" data-fv="count"></span>
    <button class="fv-x" data-fv="close" type="button" title="Leave review mode">×</button>
  </div>
  <div class="fv-tabs">
    <button data-fv="tab-regions" class="on" type="button">Regions</button>
    <button data-fv="tab-general" type="button">General</button>
  </div>
  <div class="fv-body" data-fv="body-regions">
    <p class="fv-hint">Drag a rectangle over the page to comment on that region.</p>
    <div data-fv="region-list"></div>
  </div>
  <div class="fv-body" data-fv="body-general" hidden>
    <textarea class="fv-input" data-fv="general-input" placeholder="Comment about the whole prototype…"></textarea>
    <button data-fv="general-add" type="button">Add general comment</button>
    <div data-fv="general-list"></div>
  </div>
  <div class="fv-foot">
    <div class="fv-status" data-fv="status"></div>
    <button class="fv-send" data-fv="send" type="button">Send all</button>
  </div>
</div>
<div class="fv-box" data-fv="box" hidden>
  <textarea class="fv-input" data-fv="box-input" placeholder="What is wrong or worth keeping here?"></textarea>
  <div class="fv-box-row">
    <button data-fv="box-save" type="button">Save</button>
    <button data-fv="box-delete" type="button">Delete</button>
    <button data-fv="box-cancel" type="button">Cancel</button>
  </div>
</div>
`;

main();

function main(): void {
  if (document.getElementById(ROOT_ID)) return;
  dom = mountDom();
  install();
  render();
}

function mountDom(): Dom {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);

  const root = document.createElement("div");
  root.id = ROOT_ID;
  root.innerHTML = TEMPLATE;
  document.body.append(root);

  const pick = <T extends Element>(name: string): T => {
    const found = root.querySelector<T>(`[data-fv="${name}"]`);
    if (!found) throw new Error(`feedback overlay: missing ${name}`);
    return found;
  };

  return {
    root,
    toggle: pick<HTMLButtonElement>("toggle"),
    panel: pick<HTMLDivElement>("panel"),
    count: pick<HTMLSpanElement>("count"),
    close: pick<HTMLButtonElement>("close"),
    tabRegions: pick<HTMLButtonElement>("tab-regions"),
    tabGeneral: pick<HTMLButtonElement>("tab-general"),
    bodyRegions: pick<HTMLDivElement>("body-regions"),
    bodyGeneral: pick<HTMLDivElement>("body-general"),
    regionList: pick<HTMLDivElement>("region-list"),
    generalInput: pick<HTMLTextAreaElement>("general-input"),
    generalAdd: pick<HTMLButtonElement>("general-add"),
    generalList: pick<HTMLDivElement>("general-list"),
    status: pick<HTMLDivElement>("status"),
    send: pick<HTMLButtonElement>("send"),
    markers: pick<HTMLDivElement>("markers"),
    draw: pick<HTMLDivElement>("draw"),
    marquee: pick<HTMLDivElement>("marquee"),
    box: pick<HTMLDivElement>("box"),
    boxInput: pick<HTMLTextAreaElement>("box-input"),
    boxSave: pick<HTMLButtonElement>("box-save"),
    boxDelete: pick<HTMLButtonElement>("box-delete"),
    boxCancel: pick<HTMLButtonElement>("box-cancel"),
  };
}

function install(): void {
  dom.toggle.addEventListener("click", () => setReview(!review));
  dom.close.addEventListener("click", () => setReview(false));
  dom.tabRegions.addEventListener("click", () => setTab("regions"));
  dom.tabGeneral.addEventListener("click", () => setTab("general"));
  dom.generalAdd.addEventListener("click", addGeneral);
  dom.send.addEventListener("click", () => void sendAll());
  dom.boxSave.addEventListener("click", () => void saveBox());
  dom.boxCancel.addEventListener("click", closeBox);
  dom.boxDelete.addEventListener("click", deleteEditing);
  dom.regionList.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("[data-fv-action]");
    const region = button ? store.regions.find((candidate) => candidate.id === button.dataset.fvId) : undefined;
    if (!button || !region) return;
    if (button.dataset.fvAction === "edit") openBox(region, region.rect);
    else removeRegion(region.id);
  });
  dom.generalList.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("[data-fv-action]");
    if (!button || button.dataset.fvAction !== "delete" || !button.dataset.fvId) return;
    store.general = store.general.filter((candidate) => candidate.id !== button.dataset.fvId);
    saveStore();
    render();
  });
  dom.markers.addEventListener("click", (event) => {
    const marker = (event.target as Element | null)?.closest<HTMLElement>(".fv-marker");
    const region = marker ? store.regions.find((candidate) => candidate.id === marker.dataset.fvId) : undefined;
    if (!region) return;
    event.preventDefault();
    event.stopPropagation();
    openBox(region, region.rect);
  });

  dom.draw.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { x: event.clientX + window.scrollX, y: event.clientY + window.scrollY };
    dom.draw.setPointerCapture(event.pointerId);
  });
  dom.draw.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const rect = rectBetween(drag, { x: event.clientX + window.scrollX, y: event.clientY + window.scrollY });
    dom.marquee.hidden = false;
    dom.marquee.style.left = `${rect.x - window.scrollX}px`;
    dom.marquee.style.top = `${rect.y - window.scrollY}px`;
    dom.marquee.style.width = `${rect.width}px`;
    dom.marquee.style.height = `${rect.height}px`;
  });
  dom.draw.addEventListener("pointerup", (event) => {
    if (!drag) return;
    const rect = rectBetween(drag, { x: event.clientX + window.scrollX, y: event.clientY + window.scrollY });
    drag = null;
    dom.marquee.hidden = true;
    if (rect.width < MIN_DRAG || rect.height < MIN_DRAG) return;
    openBox(null, rect);
  });
  dom.draw.addEventListener("pointercancel", () => {
    drag = null;
    dom.marquee.hidden = true;
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dom.box.hidden) closeBox();
  });
  window.addEventListener("scroll", reposition, { passive: true });
  window.addEventListener("resize", reposition);
}

/** Markers and markers only: page coordinates become client coordinates, so redraw after scroll. */
function reposition(): void {
  if (!review || scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    renderMarkers();
  });
}

function setReview(on: boolean): void {
  review = on;
  dom.toggle.classList.toggle("on", on);
  dom.toggle.textContent = on ? "Reviewing" : "Review";
  dom.panel.hidden = !on;
  dom.draw.hidden = !on;
  if (!on) {
    closeBox();
    stopStream();
  }
  renderMarkers();
}

function setTab(tab: "regions" | "general"): void {
  const regions = tab === "regions";
  dom.bodyRegions.hidden = !regions;
  dom.bodyGeneral.hidden = regions;
  dom.tabRegions.classList.toggle("on", regions);
  dom.tabGeneral.classList.toggle("on", !regions);
}

function render(): void {
  dom.count.textContent = `${store.regions.length} region · ${store.general.length} general`;
  renderMarkers();
  renderRegions();
  renderGeneral();
}

function renderMarkers(): void {
  dom.markers.innerHTML = "";
  dom.markers.hidden = !review;
  if (!review) return;
  const here = pageKey(location.href);
  store.regions.forEach((region, index) => {
    if (pageKey(region.url) !== here) return;
    const marker = document.createElement("div");
    marker.className = "fv-marker";
    marker.dataset.fvId = region.id;
    marker.title = region.comment || `Region ${index + 1}`;
    marker.style.left = `${region.rect.x - window.scrollX}px`;
    marker.style.top = `${region.rect.y - window.scrollY}px`;
    marker.style.width = `${region.rect.width}px`;
    marker.style.height = `${region.rect.height}px`;
    marker.innerHTML = `<span class="fv-num">${index + 1}</span>`;
    dom.markers.append(marker);
  });
}

function renderRegions(): void {
  if (!store.regions.length) {
    dom.regionList.innerHTML = `<p class="fv-empty">No region comments yet. Drag a rectangle over the page.</p>`;
    return;
  }
  dom.regionList.innerHTML = store.regions
    .map(
      (region, index) => `<div class="fv-item">
  <div class="fv-item-head"><span class="fv-label">#${index + 1}</span><span class="fv-url">${esc(pageKey(region.url))}</span></div>
  <div class="fv-item-text">${esc(region.comment) || "<em>(no comment)</em>"}</div>
  <div class="fv-item-actions">
    <button data-fv-action="edit" data-fv-id="${esc(region.id)}" type="button">Edit</button>
    <button data-fv-action="delete" data-fv-id="${esc(region.id)}" type="button">Delete</button>
  </div>
</div>`,
    )
    .join("");
}

function renderGeneral(): void {
  if (!store.general.length) {
    dom.generalList.innerHTML = `<p class="fv-empty">No general comments yet.</p>`;
    return;
  }
  dom.generalList.innerHTML = store.general
    .map(
      (entry, index) => `<div class="fv-item">
  <div class="fv-item-head"><span class="fv-label">G${index + 1}</span><span class="fv-url">${esc(pageKey(entry.url))}</span></div>
  <div class="fv-item-text">${esc(entry.comment)}</div>
  <div class="fv-item-actions"><button data-fv-action="delete" data-fv-id="${esc(entry.id)}" type="button">Delete</button></div>
</div>`,
    )
    .join("");
}

function addGeneral(): void {
  const comment = dom.generalInput.value.trim();
  if (!comment) return;
  store.general.push({ id: uid(), url: location.href, comment });
  dom.generalInput.value = "";
  saveStore();
  render();
}

function removeRegion(id: string): void {
  store.regions = store.regions.filter((candidate) => candidate.id !== id);
  saveStore();
  render();
}

function deleteEditing(): void {
  const id = editing?.id;
  if (!id) return;
  removeRegion(id);
  closeBox();
}

function openBox(comment: StoredRegion | null, rect: Rect): void {
  editing = { id: comment?.id ?? null, rect };
  dom.boxInput.value = comment?.comment ?? "";
  dom.boxDelete.hidden = !comment;
  dom.box.hidden = false;
  const width = dom.box.offsetWidth || 300;
  const height = dom.box.offsetHeight || 150;
  const left = clamp(rect.x - window.scrollX, 8, Math.max(8, window.innerWidth - width - 8));
  let top = rect.y - window.scrollY + rect.height + 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.y - window.scrollY - height - 8);
  dom.box.style.left = `${left}px`;
  dom.box.style.top = `${top}px`;
  dom.boxInput.focus();
}

function closeBox(): void {
  editing = null;
  dom.box.hidden = true;
  dom.boxInput.value = "";
}

async function saveBox(): Promise<void> {
  if (!editing) return;
  const { id, rect } = editing;
  const comment = dom.boxInput.value.trim();

  if (id) {
    const existing = store.regions.find((candidate) => candidate.id === id);
    if (existing) existing.comment = comment;
    saveStore();
    closeBox();
    render();
    return;
  }

  dom.boxSave.disabled = true;
  setStatus("Capturing region…");
  const evidence = await captureRegion(rect);
  dom.boxSave.disabled = false;
  store.regions.push({ id: uid(), url: location.href, comment, ...evidence });
  saveStore();
  closeBox();
  render();
  setStatus(evidence.image ? "Region saved with a PNG crop." : "Region saved without a PNG crop.", evidence.image ? "ok" : "warn");
}

/** Everything the Manager needs to look at the region without the page. */
async function captureRegion(rect: Rect): Promise<Omit<RegionFeedback, "url" | "comment">> {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const text = textInRect(rect);
  const selectors = shortPaths(rect);
  let image: string | null = null;
  const active = await ensureStream();
  if (active) {
    hideChrome(true);
    await frames(2);
    try {
      image = await grabPng(active, rect);
    } catch {
      image = null;
    }
    hideChrome(false);
  }
  return { viewport, rect, text, selectors, image };
}

async function sendAll(): Promise<void> {
  if (!store.regions.length && !store.general.length) {
    setStatus("Nothing to send yet.");
    return;
  }
  dom.send.disabled = true;
  setStatus("Sending…");
  const payload: FeedbackPayload = {
    regions: store.regions.map(stripId),
    general: store.general.map(stripId),
  };
  try {
    const response = await fetch("/api/feedback/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = (await response.json().catch(() => ({}))) as { dir?: string; error?: string };
    if (!response.ok) throw new Error(result.error ?? `${response.status} ${response.statusText}`);
    store = emptyStore();
    saveStore();
    stopStream();
    render();
    setStatus(`Sent. Folder: ${result.dir ?? "(unknown)"}`, "ok");
  } catch (error) {
    setStatus(`Send failed: ${error instanceof Error ? error.message : String(error)}`, "bad");
  } finally {
    dom.send.disabled = false;
  }
}

function setStatus(message: string, kind: "ok" | "bad" | "warn" | "" = ""): void {
  dom.status.textContent = message;
  dom.status.dataset.kind = kind;
}

// --- screen capture -------------------------------------------------------------------

/** One getDisplayMedia prompt per review session; the track is stopped when it is not needed. */
async function ensureStream(): Promise<MediaStream | null> {
  const live = stream?.getVideoTracks().some((track) => track.readyState === "live") ?? false;
  if (stream && live) return stream;
  if (!navigator.mediaDevices?.getDisplayMedia) return null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      preferCurrentTab: true,
    } as unknown as MediaStreamConstraints);
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      stream = null;
    });
    return stream;
  } catch {
    stream = null;
    return null;
  }
}

function stopStream(): void {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
}

/** Grab one frame, crop it to the region (devicePixelRatio and scroll included), keep it small. */
async function grabPng(active: MediaStream, rect: Rect): Promise<string | null> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = active;
  try {
    await video.play();
  } catch {
    return null;
  }
  await frames(2);

  const frameWidth = video.videoWidth;
  const frameHeight = video.videoHeight;
  if (!frameWidth || !frameHeight) return null;

  const scaleX = frameWidth / Math.max(1, window.innerWidth);
  const scaleY = frameHeight / Math.max(1, window.innerHeight);
  const clientX = rect.x - window.scrollX;
  const clientY = rect.y - window.scrollY;
  if (clientX < 0 || clientY < 0) return null;
  const sourceX = clientX * scaleX;
  const sourceY = clientY * scaleY;
  const sourceWidth = Math.min(rect.width * scaleX, frameWidth - sourceX);
  const sourceHeight = Math.min(rect.height * scaleY, frameHeight - sourceY);
  if (sourceWidth < 2 || sourceHeight < 2) return null;

  const outputScale = Math.min(1, MAX_PNG_WIDTH / sourceWidth);
  const outputWidth = Math.max(1, Math.round(sourceWidth * outputScale));
  const outputHeight = Math.max(1, Math.round(sourceHeight * outputScale));

  const frame = document.createElement("canvas");
  frame.width = frameWidth;
  frame.height = frameHeight;
  const frameContext = frame.getContext("2d");
  if (!frameContext) return null;
  frameContext.drawImage(video, 0, 0, frameWidth, frameHeight);

  const crop = document.createElement("canvas");
  crop.width = outputWidth;
  crop.height = outputHeight;
  const cropContext = crop.getContext("2d");
  if (!cropContext) return null;
  cropContext.drawImage(frame, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, outputWidth, outputHeight);
  return crop.toDataURL("image/png").split(",")[1] ?? null;
}

/** Hide the overlay itself so the crop shows the page, not the review chrome. */
function hideChrome(hidden: boolean): void {
  dom.root.style.visibility = hidden ? "hidden" : "";
}

// --- evidence -------------------------------------------------------------------------

/** Text nodes whose box intersects the rectangle, in document order, capped at ~1 KB. */
function textInRect(rect: Rect): string {
  const target = clientRectOf(rect);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest(`#${ROOT_ID}, script, style, noscript`)) return NodeFilter.FILTER_REJECT;
      return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const parts: string[] = [];
  let length = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;
    if (!intersects(box, target)) continue;
    parts.push(text);
    length += text.length;
    if (length >= MAX_TEXT) break;
  }
  return parts.join(" ").slice(0, MAX_TEXT).trim();
}

/** Short CSS paths of the elements under a 3×3 grid of points inside the rectangle. */
function shortPaths(rect: Rect): string[] {
  const target = clientRectOf(rect);
  const paths: string[] = [];
  for (const fy of [0.2, 0.5, 0.8]) {
    for (const fx of [0.2, 0.5, 0.8]) {
      const x = target.left + (target.right - target.left) * fx;
      const y = target.top + (target.bottom - target.top) * fy;
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const element = document.elementsFromPoint(x, y).find((candidate) => !candidate.closest(`#${ROOT_ID}`));
      if (!element) continue;
      const path = shortPath(element);
      if (paths.includes(path)) continue;
      paths.push(path);
      if (paths.length >= 5) return paths;
    }
  }
  return paths;
}

function shortPath(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== document.documentElement && parts.length < 4) {
    parts.unshift(step(current));
    if (current.id) break;
    current = current.parentElement;
  }
  return parts.join(" > ").slice(0, 300);
}

function step(element: Element): string {
  const tag = element.tagName.toLowerCase();
  if (element.id) return `${tag}#${element.id}`;
  const classes = [...element.classList].filter((name) => !name.startsWith("fv-")).slice(0, 2).join(".");
  return classes ? `${tag}.${classes}` : tag;
}

// --- storage --------------------------------------------------------------------------

function loadStore(): Store {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as Partial<Store>;
    return {
      regions: Array.isArray(parsed.regions) ? parsed.regions : [],
      general: Array.isArray(parsed.general) ? parsed.general : [],
    };
  } catch {
    return emptyStore();
  }
}

function saveStore(): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // Browser storage is full: keep the text, drop the PNG crops.
    store = { ...store, regions: store.regions.map((region) => ({ ...region, image: null })) };
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch {
      // Nothing else to try; the comments stay in memory for this page.
    }
    setStatus("Browser storage is full: saved comments without their PNG crops.", "warn");
  }
}

// --- helpers --------------------------------------------------------------------------

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function stripId<T extends { id: string }>(value: T): Omit<T, "id"> {
  const { id: _id, ...rest } = value;
  return rest;
}

function pageKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

function rectBetween(start: { x: number; y: number }, end: { x: number; y: number }): Rect {
  return {
    x: Math.round(Math.min(start.x, end.x)),
    y: Math.round(Math.min(start.y, end.y)),
    width: Math.round(Math.abs(end.x - start.x)),
    height: Math.round(Math.abs(end.y - start.y)),
  };
}

function clientRectOf(rect: Rect): { left: number; top: number; right: number; bottom: number } {
  const left = rect.x - window.scrollX;
  const top = rect.y - window.scrollY;
  return { left, top, right: left + rect.width, bottom: top + rect.height };
}

function intersects(
  box: { left: number; top: number; right: number; bottom: number },
  target: { left: number; top: number; right: number; bottom: number },
): boolean {
  return box.left < target.right && box.right > target.left && box.top < target.bottom && box.bottom > target.top;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

async function frames(count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

function esc(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}
