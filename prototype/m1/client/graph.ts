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
import type { GraphData } from "../src/domain.ts";
import { hideItemCard, showItemCard } from "./hover.ts";

const SVG = "http://www.w3.org/2000/svg";
const TEXT = "#d9e0ea";
const BG = "#0f1115";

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

/** Stable colour per Tracked Repository. */
function repoColor(repo: string): string {
  let hash = 0;
  for (let index = 0; index < repo.length; index++) hash = (hash * 31 + repo.charCodeAt(index)) % 360;
  return `hsl(${hash}, 62%, 62%)`;
}

/** Mount the Relation Graph into `#graph` and report its size in `#graph-foot`. */
export function mountGraph(container: HTMLElement, footer: HTMLElement | null, data: GraphData): void {
  container.replaceChildren();
  const svg = document.createElementNS(SVG, "svg");
  const edgeLayer = document.createElementNS(SVG, "g");
  const nodeLayer = document.createElementNS(SVG, "g");
  svg.append(edgeLayer, nodeLayer);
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
        node.shape.setAttribute("x", String(x - 6));
        node.shape.setAttribute("y", String(y - 6));
      }
      if (node.text) {
        node.text.setAttribute("x", String(x));
        node.text.setAttribute("y", String(y + 18));
      }
    }
  }

  for (const edge of edges) {
    const line = document.createElementNS(SVG, "line");
    line.setAttribute("stroke", edge.closing ? "#e0705a" : "#3a4553");
    line.setAttribute("stroke-width", edge.closing ? "2" : "1.2");
    if (!edge.closing) line.setAttribute("stroke-dasharray", "4 3");
    edge.line = line;
    edgeLayer.append(line);
  }

  for (const node of nodes) {
    const color = repoColor(node.repo);
    let shape: SVGCircleElement | SVGRectElement;
    if (node.kind === "issue") {
      const rect = document.createElementNS(SVG, "rect");
      rect.setAttribute("width", "12");
      rect.setAttribute("height", "12");
      rect.setAttribute("rx", "2");
      rect.setAttribute("fill", color);
      rect.setAttribute("stroke", BG);
      shape = rect;
    } else {
      const circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("r", "8");
      circle.setAttribute("fill", color);
      circle.setAttribute("stroke", BG);
      circle.setAttribute("stroke-width", "2");
      shape = circle;
    }
    shape.setAttribute("data-gh-item", node.id);
    shape.style.cursor = "pointer";
    shape.addEventListener("mouseenter", (event) => showItemCard(node.id, (event as MouseEvent).clientX, (event as MouseEvent).clientY));
    shape.addEventListener("mouseleave", hideItemCard);

    const text = document.createElementNS(SVG, "text");
    text.textContent = node.label;
    text.setAttribute("fill", TEXT);
    text.setAttribute("font-size", "11");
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

  if (footer) footer.textContent = `${nodes.length} nodes · ${edges.length} edges · d3-force + SVG`;
}
