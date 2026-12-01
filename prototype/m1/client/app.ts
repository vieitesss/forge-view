// Client entry for every screen.

import { buildGraph } from "../src/domain.ts";
import type { GraphData } from "../src/domain.ts";
import { mountGraph } from "./graph.ts";
import { startHome } from "./home.ts";
import { installHoverCards } from "./hover.ts";

installHoverCards();

interface Embedded {
  graph?: GraphData;
  bundles?: Record<string, number>;
}

function embedded(): Embedded {
  const element = document.getElementById("forge-data");
  if (!element?.textContent) return {};
  try {
    return JSON.parse(element.textContent) as Embedded;
  } catch {
    return {};
  }
}

const data = embedded();
const graphElement = document.getElementById("graph");
const footer = document.getElementById("graph-foot");
const list = document.getElementById("inflight");

if (list && graphElement) {
  startHome({ list, graph: graphElement, footer, status: document.getElementById("stream-status") });
} else if (graphElement) {
  mountGraph(graphElement, footer, data.graph ?? buildGraph([]));
}
