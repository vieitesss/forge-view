// Graph view: one Relation Graph, two candidate libraries behind a switch.
// Each library is its own bundle, loaded on demand, so the switch shows the real cost.

import type { GraphData } from "../src/domain.ts";
import { hideItemCard, showItemCard } from "./hover.ts";

export interface GraphRenderer {
  update(data: GraphData): void;
  destroy(): void;
}

export type GraphHover = (id: string | null, x: number, y: number) => void;
export type GraphRendererFactory = (container: HTMLElement, hover: GraphHover) => GraphRenderer;

declare global {
  interface Window {
    __forgeGraphRenderers?: Record<string, GraphRendererFactory>;
  }
}

const scripts: Record<string, string> = {
  cytoscape: "/assets/graph-cytoscape.js",
  d3: "/assets/graph-d3.js",
};

const loading = new Map<string, Promise<void>>();

function loadLibrary(name: string): Promise<void> {
  const started = loading.get(name);
  if (started) return started;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.type = "module";
    script.src = scripts[name] as string;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`could not load ${scripts[name]}`));
    document.head.append(script);
  });
  loading.set(name, promise);
  return promise;
}

export interface GraphView {
  setData(data: GraphData): void;
}

/**
 * Mount the Relation Graph into `container`, wired to the `#lib-switch` buttons.
 * If `footer` is given it reports nodes, edges, load time and bundle size.
 */
export function mountGraph(container: HTMLElement, footer: HTMLElement | null, initial: GraphData): GraphView {
  let data = initial;
  let current: GraphRenderer | null = null;
  let activeLib = "";

  const hover: GraphHover = (id, x, y) => {
    if (id) void showItemCard(id, x, y);
    else hideItemCard();
  };

  const report = (extra: string) => {
    if (!footer) return;
    footer.innerHTML = `<span class="legend">${data.nodes.length} nodes · ${data.edges.length} edges · ${esc(activeLib)}${extra}</span>`;
  };

  const use = async (name: string): Promise<void> => {
    const started = performance.now();
    try {
      await loadLibrary(name);
    } catch (error) {
      if (footer) footer.textContent = String(error);
      return;
    }
    const factory = window.__forgeGraphRenderers?.[name];
    if (!factory) {
      if (footer) footer.textContent = `${name} did not register a renderer`;
      return;
    }
    if (current) {
      current.destroy();
      container.replaceChildren();
    }
    current = factory(container, hover);
    current.update(data);
    activeLib = name === "d3" ? "d3-force + SVG" : "Cytoscape.js";
    for (const button of document.querySelectorAll<HTMLButtonElement>("#lib-switch [data-lib]")) {
      button.classList.toggle("active", button.dataset["lib"] === name);
    }
    report(` · mounted in ${Math.round(performance.now() - started)} ms`);
    localStorage.setItem("forge-graph-lib", name);
  };

  const requested = new URLSearchParams(location.search).get("graph") ?? localStorage.getItem("forge-graph-lib");
  const initialLib = requested === "d3" || requested === "cytoscape" ? requested : "cytoscape";
  void use(initialLib);
  for (const button of document.querySelectorAll<HTMLButtonElement>("#lib-switch [data-lib]")) {
    button.addEventListener("click", () => {
      void use(button.dataset["lib"] as string);
      const url = new URL(location.href);
      url.searchParams.set("graph", button.dataset["lib"] as string);
      history.replaceState(null, "", url);
    });
  }

  return {
    setData(next: GraphData) {
      data = next;
      current?.update(data);
      report("");
    },
  };
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

/** Stable colour per Tracked Repository, shared by both renderers. */
export function repoColor(repo: string): string {
  let hash = 0;
  for (let i = 0; i < repo.length; i++) hash = (hash * 31 + repo.charCodeAt(i)) % 360;
  return `hsl(${hash}, 62%, 62%)`;
}
