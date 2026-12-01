// The Relation Graph: a d3-force simulation drawn on plain SVG by hand.

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { drag } from "d3-drag";
import { select } from "d3-selection";
import { FOCUS_COLOR, STATE_COLOR, type GraphData } from "../src/domain.ts";
import { hideItemCard, showItemCard } from "./hover.ts";

const SVG = "http://www.w3.org/2000/svg";
// Theme colours live in CSS custom properties (html.ts), so the graph follows the system theme.
const TEXT = "var(--text)";
const BG = "var(--bg)";

interface SimNode extends SimulationNodeDatum {
  id: string;
  label: string;
  repo: string;
  kind: "pr" | "issue";
  state: string;
  cluster: { x: number; y: number };
  shape?: SVGCircleElement | SVGRectElement;
  text?: SVGTextElement;
}

interface SimEdge extends SimulationLinkDatum<SimNode> {
  closing: boolean;
  source: SimNode | string;
  target: SimNode | string;
  line?: SVGLineElement;
}

const CLOSING = "var(--closing)";
const PLAIN = "var(--edge)";

/** One arrowhead per edge kind; the tip lands just outside the target node. */
function arrowMarker(id: string, color: string): SVGMarkerElement {
  const marker = document.createElementNS(SVG, "marker");
  marker.setAttribute("id", id);
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "21");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "10");
  marker.setAttribute("markerHeight", "10");
  marker.setAttribute("markerUnits", "userSpaceOnUse");
  marker.setAttribute("orient", "auto");
  marker.setAttribute("overflow", "visible");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", "M0 0 L10 5 L0 10 Z");
  path.style.fill = color;
  marker.append(path);
  return marker;
}

/** Mount the Relation Graph into `#graph`. Drag a node to move it; it stays pinned where dropped, double-click unpins. */
export function mountGraph(container: HTMLElement, data: GraphData): void {
  container.replaceChildren();
  const svg = document.createElementNS(SVG, "svg");
  const edgeLayer = document.createElementNS(SVG, "g");
  const nodeLayer = document.createElementNS(SVG, "g");
  const defs = document.createElementNS(SVG, "defs");
  defs.append(arrowMarker("arrow-closing", CLOSING), arrowMarker("arrow-plain", PLAIN));
  svg.append(defs, edgeLayer, nodeLayer);
  container.append(svg);

  let width = container.clientWidth || 600;
  let height = container.clientHeight || 420;

  const repos = [...new Set(data.nodes.map((node) => node.repo))];
  const radius = Math.min(width, height) * 0.33;
  let nodes: SimNode[] = data.nodes.map((node) => {
    const index = repos.indexOf(node.repo);
    const angle = (index / Math.max(repos.length, 1)) * Math.PI * 2;
    return {
      ...node,
      cluster: { x: width / 2 + Math.cos(angle) * radius, y: height / 2 + Math.sin(angle) * radius },
      x: width / 2 + (Math.random() - 0.5) * 60,
      y: height / 2 + (Math.random() - 0.5) * 60,
    };
  });
  let edges: SimEdge[] = data.edges.map((edge) => ({ source: edge.source, target: edge.target, closing: edge.closing }));

  const simulation = forceSimulation<SimNode>([])
    .force("charge", forceManyBody<SimNode>().strength(-190))
    .force("link", forceLink<SimNode, SimEdge>([]).id((node) => node.id).distance(72).strength(0.45))
    .force("collide", forceCollide<SimNode>(14))
    .force("x", forceX<SimNode>(width / 2).strength(0.04))
    .force("y", forceY<SimNode>(height / 2).strength(0.04))
    .force("center", forceCenter(width / 2, height / 2))
    .on("tick", draw);

  function draw(): void {
    for (const edge of edges) {
      if (!edge.line) continue;
      const source = edge.source as SimNode;
      const target = edge.target as SimNode;
      edge.line.setAttribute("x1", String(source.x ?? 0));
      edge.line.setAttribute("y1", String(source.y ?? 0));
      edge.line.setAttribute("x2", String(target.x ?? 0));
      edge.line.setAttribute("y2", String(target.y ?? 0));
    }
    for (const node of nodes) {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      if (node.shape instanceof SVGCircleElement) {
        node.shape.setAttribute("cx", String(x));
        node.shape.setAttribute("cy", String(y));
      } else if (node.shape) {
        const half = Number(node.shape.getAttribute("width")) / 2;
        node.shape.setAttribute("x", String(x - half));
        node.shape.setAttribute("y", String(y - half));
      }
      if (node.text) {
        node.text.setAttribute("x", String(x));
        node.text.setAttribute("y", String(y + (node.id === data.focus ? 24 : 20)));
      }
    }
  }

  // The simulation stays warm while a node is held, and the drop point becomes a pin.
  const dragNodes = drag<SVGCircleElement | SVGRectElement, SimNode>()
    .on("start", (event, node) => {
      if (!event.active) simulation.alphaTarget(0.3).restart();
      node.fx = node.x;
      node.fy = node.y;
      hideItemCard();
    })
    .on("drag", (event, node) => {
      node.fx = event.x;
      node.fy = event.y;
    })
    .on("end", (event) => {
      if (!event.active) simulation.alphaTarget(0);
    });

  for (const edge of edges) {
    const line = document.createElementNS(SVG, "line");
    line.style.stroke = edge.closing ? CLOSING : PLAIN;
    line.setAttribute("stroke-width", edge.closing ? "2" : "1.2");
    line.setAttribute("marker-end", `url(#arrow-${edge.closing ? "closing" : "plain"})`);
    if (!edge.closing) line.setAttribute("stroke-dasharray", "4 3");
    edge.line = line;
    edgeLayer.append(line);
  }

  for (const node of nodes) {
    const color = STATE_COLOR[node.state as keyof typeof STATE_COLOR] ?? PLAIN;
    const focused = node.id === data.focus;
    let shape: SVGCircleElement | SVGRectElement;
    if (node.kind === "issue") {
      const rect = document.createElementNS(SVG, "rect");
      rect.setAttribute("width", focused ? "16" : "12");
      rect.setAttribute("height", focused ? "16" : "12");
      rect.setAttribute("rx", "2");
      shape = rect;
    } else {
      const circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("r", focused ? "11" : "8");
      shape = circle;
    }
    shape.style.fill = color;
    shape.style.stroke = focused ? FOCUS_COLOR : BG;
    shape.setAttribute("stroke-width", focused ? "3" : "2");
    shape.setAttribute("data-gh-item", node.id);
    shape.style.cursor = "grab";
    shape.addEventListener("mouseenter", (event) => showItemCard(node.id, (event as MouseEvent).clientX, (event as MouseEvent).clientY));
    shape.addEventListener("mouseleave", hideItemCard);
    shape.addEventListener("dblclick", () => {
      node.fx = null;
      node.fy = null;
      simulation.alpha(0.3).restart();
    });
    select<SVGCircleElement | SVGRectElement, SimNode>(shape).datum(node).call(dragNodes);

    const text = document.createElementNS(SVG, "text");
    text.textContent = node.label;
    text.style.fill = TEXT;
    text.setAttribute("font-size", "11");
    if (node.id === data.focus) text.setAttribute("font-weight", "700");
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("pointer-events", "none");

    node.shape = shape;
    node.text = text;
    nodeLayer.append(shape, text);
  }

  simulation.nodes(nodes).force("link", forceLink<SimNode, SimEdge>(edges).id((node) => node.id).distance(72).strength(0.45)).alpha(0.9).restart();
  draw();

  window.addEventListener("resize", () => {
    width = container.clientWidth || width;
    height = container.clientHeight || height;
    simulation.force("center", forceCenter(width / 2, height / 2)).alpha(0.3).restart();
  });
}
