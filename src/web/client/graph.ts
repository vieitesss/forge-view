// The Relation Graph in the browser: a d3-force simulation drawn on plain SVG by hand. The
// server ships the data as JSON in #graph-data; this mounts it into #graph.

import { drag } from "d3-drag";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { select } from "d3-selection";

import { HUB_RADIUS, INK_COLOR, NODE_RADIUS, PR_RADIUS, PR_SIDE, STATE_COLOR, type GraphData, type GraphNode } from "../graph.ts";
import { stemPath } from "./geometry.ts";
import { hideItemCard } from "./hover.ts";

const SVG = "http://www.w3.org/2000/svg";
/** Half the stem's width: a mention is 3px plain, a Link that closes 5px. */
const EDGE_HALF = 1.5;
const CLOSING_HALF = 2.5;

interface SimNode extends SimulationNodeDatum, GraphNode {
  shape?: SVGCircleElement | SVGRectElement;
  text?: SVGTextElement;
}

interface SimEdge extends SimulationLinkDatum<SimNode> {
  closing: boolean;
  source: SimNode | string;
  target: SimNode | string;
  path?: SVGPathElement;
}

/** Half the drawn size plus the node's own background stroke: how far its edge is from the centre. */
const nodeRadius = (node: GraphNode, focused: boolean): number => (focused ? HUB_RADIUS : node.kind === "pr" ? PR_SIDE / 2 : NODE_RADIUS) + (focused ? 0 : 1);

/** Draw `data` into `container`. Drag a node to move it (it stays pinned; double-click unpins); click opens its page. */
export function mountGraph(container: HTMLElement, data: GraphData): void {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "graph-canvas");
  const edgeLayer = document.createElementNS(SVG, "g");
  const nodeLayer = document.createElementNS(SVG, "g");
  svg.append(edgeLayer, nodeLayer);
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
    .force("collide", forceCollide<SimNode>((node) => nodeRadius(node, focused(node)) + 6))
    .force("x", forceX<SimNode>(width / 2).strength(0.02))
    .force("y", forceY<SimNode>(height / 2).strength(0.25))
    .force("center", forceCenter(width / 2, height / 2))
    .on("tick", draw);

  function draw(): void {
    for (const edge of edges) {
      const source = edge.source as SimNode;
      const target = edge.target as SimNode;
      if (!edge.path) continue;
      edge.path.setAttribute(
        "d",
        stemPath(
          { x: source.x ?? 0, y: source.y ?? 0 },
          { x: target.x ?? 0, y: target.y ?? 0 },
          nodeRadius(source, focused(source)),
          nodeRadius(target, focused(target)),
          edge.closing ? CLOSING_HALF : EDGE_HALF,
        ),
      );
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
      node.text?.setAttribute("y", String(y + nodeRadius(node, focused(node)) + 13));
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
    const path = document.createElementNS(SVG, "path");
    path.style.fill = INK_COLOR;
    edge.path = path;
    edgeLayer.append(path);
  }

  for (const node of nodes) {
    const isFocus = focused(node);
    let shape: SVGCircleElement | SVGRectElement;
    if (node.kind === "pr" && !isFocus) {
      // A PR is the app icon's rounded square.
      const rect = document.createElementNS(SVG, "rect");
      rect.setAttribute("width", String(PR_SIDE));
      rect.setAttribute("height", String(PR_SIDE));
      rect.setAttribute("rx", String(PR_RADIUS));
      shape = rect;
    } else {
      // An Issue, a target the cache does not know, and the focus Item: the icon's circles.
      const circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("r", String(isFocus ? HUB_RADIUS : NODE_RADIUS));
      shape = circle;
    }
    shape.style.fill = isFocus ? INK_COLOR : node.state ? STATE_COLOR[node.state] : "var(--muted)";
    // The focus hub is marked by its size and ink, so it wears no ring.
    if (!isFocus) {
      shape.style.stroke = "var(--bg)";
      shape.setAttribute("stroke-width", "2");
    }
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
  const resized = new ResizeObserver(() => {
    // A replaced page detaches the graph, which reports one last 0×0 size: let it go, and stop
    // the simulation drawing into a node no one sees.
    if (!container.isConnected) {
      resized.disconnect();
      simulation.stop();
      return;
    }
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
  });
  resized.observe(container);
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
