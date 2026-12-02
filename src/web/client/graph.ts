// The Relation Graph in the browser: a d3-force simulation drawn on plain SVG by hand. The
// server ships the data as JSON in #graph-data; this mounts it into #graph.

import { drag } from "d3-drag";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { select } from "d3-selection";

import { FOCUS_COLOR, STATE_COLOR, type GraphData, type GraphNode } from "../graph.ts";
import { arrowTip } from "./geometry.ts";
import { hideItemCard } from "./hover.ts";

const SVG = "http://www.w3.org/2000/svg";
const CLOSING = "var(--closing)";
const PLAIN = "var(--edge)";
const ARROW = 10;

interface SimNode extends SimulationNodeDatum, GraphNode {
  shape?: SVGCircleElement | SVGRectElement;
  text?: SVGTextElement;
}

interface SimEdge extends SimulationLinkDatum<SimNode> {
  closing: boolean;
  source: SimNode | string;
  target: SimNode | string;
  line?: SVGLineElement;
}

/** Half the drawn size plus half the stroke: how far the node's edge is from its centre. */
const nodeRadius = (node: GraphNode, focused: boolean): number => (node.kind === "issue" ? (focused ? 8 : 6) : focused ? 11 : 8) + (focused ? 1.5 : 1);

/** One arrowhead per edge kind. Its tip is the end of the line, which `draw` stops on the node's edge. */
function arrowMarker(id: string, color: string): SVGMarkerElement {
  const marker = document.createElementNS(SVG, "marker");
  marker.setAttribute("id", id);
  marker.setAttribute("viewBox", `0 0 ${ARROW} ${ARROW}`);
  marker.setAttribute("refX", String(ARROW));
  marker.setAttribute("refY", String(ARROW / 2));
  marker.setAttribute("markerWidth", String(ARROW));
  marker.setAttribute("markerHeight", String(ARROW));
  marker.setAttribute("markerUnits", "userSpaceOnUse");
  marker.setAttribute("orient", "auto");
  marker.setAttribute("overflow", "visible");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", `M0 0 L${ARROW} ${ARROW / 2} L0 ${ARROW} Z`);
  path.style.fill = color;
  marker.append(path);
  return marker;
}

/** Draw `data` into `container`. Drag a node to move it (it stays pinned; double-click unpins); click opens its page. */
export function mountGraph(container: HTMLElement, data: GraphData): void {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "graph-canvas");
  const edgeLayer = document.createElementNS(SVG, "g");
  const nodeLayer = document.createElementNS(SVG, "g");
  const defs = document.createElementNS(SVG, "defs");
  defs.append(arrowMarker("arrow-closing", CLOSING), arrowMarker("arrow-plain", PLAIN));
  svg.append(defs, edgeLayer, nodeLayer);
  container.prepend(svg);

  // A hidden tab has no size yet; the observer below re-centres once it shows.
  let width = container.clientWidth || 600;
  let height = container.clientHeight || 360;

  const nodes: SimNode[] = data.nodes.map((node) => ({ ...node, x: width / 2 + (Math.random() - 0.5) * 60, y: height / 2 + (Math.random() - 0.5) * 60 }));
  const edges: SimEdge[] = data.edges.map((edge) => ({ ...edge }));
  const focused = (node: SimNode): boolean => node.id === data.focus;

  const simulation = forceSimulation<SimNode>(nodes)
    .force("charge", forceManyBody<SimNode>().strength(-190))
    .force("link", forceLink<SimNode, SimEdge>(edges).id((node) => node.id).distance(80).strength(0.45))
    .force("collide", forceCollide<SimNode>(16))
    .force("x", forceX<SimNode>(width / 2).strength(0.02))
    .force("y", forceY<SimNode>(height / 2).strength(0.25))
    .force("center", forceCenter(width / 2, height / 2))
    .on("tick", draw);

  function draw(): void {
    for (const edge of edges) {
      const source = edge.source as SimNode;
      const target = edge.target as SimNode;
      if (!edge.line) continue;
      const tip = arrowTip({ x: source.x ?? 0, y: source.y ?? 0 }, { x: target.x ?? 0, y: target.y ?? 0 }, nodeRadius(target, focused(target)));
      edge.line.setAttribute("x1", String(source.x ?? 0));
      edge.line.setAttribute("y1", String(source.y ?? 0));
      edge.line.setAttribute("x2", String(tip.x));
      edge.line.setAttribute("y2", String(tip.y));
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
      node.text?.setAttribute("x", String(x));
      node.text?.setAttribute("y", String(y + (focused(node) ? 26 : 22)));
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
    const isFocus = focused(node);
    let shape: SVGCircleElement | SVGRectElement;
    if (node.kind === "issue") {
      const rect = document.createElementNS(SVG, "rect");
      const side = isFocus ? 16 : 12;
      rect.setAttribute("width", String(side));
      rect.setAttribute("height", String(side));
      rect.setAttribute("rx", "2");
      shape = rect;
    } else {
      const circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("r", String(isFocus ? 11 : 8));
      shape = circle;
    }
    shape.style.fill = node.state ? STATE_COLOR[node.state] : "var(--muted)";
    shape.style.stroke = isFocus ? FOCUS_COLOR : "var(--bg)";
    shape.setAttribute("stroke-width", isFocus ? "3" : "2");
    shape.setAttribute("data-gh-item", node.id); // the delegated hover card (hover.ts) reads this
    shape.style.cursor = "grab";
    shape.addEventListener("click", (event) => {
      // d3-drag suppresses the click that ends a drag, so a click here is a real click.
      if (!event.defaultPrevented) location.assign(`/item/${node.repo}/${node.number}`);
    });
    shape.addEventListener("dblclick", () => {
      node.fx = null;
      node.fy = null;
      simulation.alpha(0.3).restart();
    });
    select<SVGCircleElement | SVGRectElement, SimNode>(shape).datum(node).call(dragNodes);

    const text = document.createElementNS(SVG, "text");
    text.textContent = `#${node.number}`;
    text.style.fill = "var(--text)";
    text.setAttribute("font-size", "11");
    if (isFocus) text.setAttribute("font-weight", "700");
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("pointer-events", "none");

    node.shape = shape;
    node.text = text;
    nodeLayer.append(shape, text);
  }

  draw();
  new ResizeObserver(() => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w;
    height = h;
    simulation
      .force("center", forceCenter(width / 2, height / 2))
      .force("x", forceX<SimNode>(width / 2).strength(0.02))
      .force("y", forceY<SimNode>(height / 2).strength(0.25))
      .alpha(0.3)
      .restart();
  }).observe(container);
}

const mounted = new WeakSet<HTMLElement>();

/** Mount the graph the page carries, if any. Safe to call again after the page is replaced. */
export function mountPageGraph(): void {
  const container = document.getElementById("graph");
  const json = document.getElementById("graph-data")?.textContent;
  // A replaced page brings a new element; the same one is never mounted twice.
  if (container && json && !mounted.has(container)) {
    mounted.add(container); mountGraph(container, JSON.parse(json) as GraphData);
  }
}
