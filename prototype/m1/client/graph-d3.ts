// Candidate 2: d3-force simulation drawn on plain SVG by hand. No layout engine, no
// canvas, ~15 kB of library. Registers a renderer factory on window.

import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import type { GraphData } from "../src/domain.ts";
import { repoColor, type GraphHover, type GraphRenderer } from "./graph.ts";

const SVG = "http://www.w3.org/2000/svg";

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

export function registerD3Renderer(hover: GraphHover, container: HTMLElement): GraphRenderer {
  const svg = document.createElementNS(SVG, "svg");
  const edgeLayer = document.createElementNS(SVG, "g");
  const nodeLayer = document.createElementNS(SVG, "g");
  svg.append(edgeLayer, nodeLayer);
  container.append(svg);

  let width = container.clientWidth || 600;
  let height = container.clientHeight || 420;
  let nodes: SimNode[] = [];
  let edges: SimEdge[] = [];

  const simulation = forceSimulation<SimNode>([])
    .force("charge", forceManyBody<SimNode>().strength(-190))
    .force("link", forceLink<SimNode, SimEdge>([]).id((node) => node.id).distance(72).strength(0.45))
    .force("collide", forceCollide<SimNode>(14))
    .force("x", forceX<SimNode>(width / 2).strength(0.06))
    .force("y", forceY<SimNode>(height / 2).strength(0.06))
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
        node.text.setAttribute("y", String(y + 17));
      }
    }
  }

  function render(data: GraphData): void {
    const previous = new Map(nodes.map((node) => [node.id, node]));
    const repos = [...new Set(data.nodes.map((node) => node.repo))];
    const radius = Math.min(width, height) * 0.33;
    nodes = data.nodes.map((node) => {
      const old = previous.get(node.id);
      const index = repos.indexOf(node.repo);
      const angle = (index / Math.max(repos.length, 1)) * Math.PI * 2;
      return {
        ...node,
        cluster: { x: width / 2 + Math.cos(angle) * radius, y: height / 2 + Math.sin(angle) * radius },
        x: old?.x ?? width / 2 + (Math.random() - 0.5) * 60,
        y: old?.y ?? height / 2 + (Math.random() - 0.5) * 60,
        vx: 0,
        vy: 0,
      };
    });
    edges = data.edges.map((edge) => ({ source: edge.source, target: edge.target, closing: edge.closing }));

    edgeLayer.replaceChildren();
    nodeLayer.replaceChildren();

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
        rect.setAttribute("stroke", node.state === "CLOSED" ? "#e0705a" : "#0f1115");
        shape = rect;
      } else {
        const circle = document.createElementNS(SVG, "circle");
        circle.setAttribute("r", "8");
        circle.setAttribute("fill", color);
        circle.setAttribute("stroke", "#0f1115");
        circle.setAttribute("stroke-width", "2");
        shape = circle;
      }
      shape.setAttribute("data-gh-item", node.id);
      shape.style.cursor = "pointer";
      shape.addEventListener("mouseenter", (event) => hover(node.id, (event as MouseEvent).clientX, (event as MouseEvent).clientY));
      shape.addEventListener("mouseleave", () => hover(null, 0, 0));

      const text = document.createElementNS(SVG, "text");
      text.textContent = node.label;
      text.setAttribute("fill", "#d9e0ea");
      text.setAttribute("font-size", "9");
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("pointer-events", "none");

      node.shape = shape;
      node.text = text;
      nodeLayer.append(shape, text);
    }

    simulation
      .nodes(nodes)
      .force("link", forceLink<SimNode, SimEdge>(edges).id((node) => node.id).distance(72).strength(0.45))
      .force("x", forceX<SimNode>(width / 2).strength(0.04))
      .force(
        "cluster-x",
        forceX<SimNode>((node) => node.cluster.x).strength(0.22),
      )
      .force(
        "cluster-y",
        forceY<SimNode>((node) => node.cluster.y).strength(0.22),
      )
      .alpha(0.9)
      .restart();
    draw();
  }

  const resize = () => {
    width = container.clientWidth || width;
    height = container.clientHeight || height;
    simulation.force("center", forceCenter(width / 2, height / 2)).alpha(0.3).restart();
  };
  window.addEventListener("resize", resize);

  return {
    update(data: GraphData) {
      render(data);
    },
    destroy() {
      window.removeEventListener("resize", resize);
      simulation.stop();
      svg.remove();
    },
  };
}

window.__forgeGraphRenderers = {
  ...(window.__forgeGraphRenderers ?? {}),
  d3: (container: HTMLElement, hover: GraphHover) => registerD3Renderer(hover, container),
};
