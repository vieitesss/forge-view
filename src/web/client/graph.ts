// The Relation Graph in the browser: a d3-force simulation drawn on plain SVG by hand. The
// server ships the data as JSON in #graph-data; this mounts it into #graph.

import { drag } from "d3-drag";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { select } from "d3-selection";

import { fittedHeight, HUB_RADIUS, INK_COLOR, LABEL_GAP, NODE_RADIUS, PR_RADIUS, PR_SIDE, STATE_COLOR, SUB_ISSUE_CHILD_HALF, SUB_ISSUE_PARENT_HALF, type GraphData, type GraphEdge, type GraphNode } from "../graph.ts";
import { stemPath } from "./geometry.ts";
import { suppressItemCard } from "./hover.ts";

const SVG = "http://www.w3.org/2000/svg";
/** Half the closing stem's drawn width: a Link that closes is the app icon's 5px flared stem. */
const CLOSING_HALF = 2.5;
/** The canvas's own breathing room over the legend and under the lowest label: the --space-3 step. */
const GRAPH_GAP = 8;

interface SimNode extends SimulationNodeDatum, GraphNode {
  shape?: SVGCircleElement | SVGRectElement;
  text?: SVGTextElement;
}

interface SimEdge extends SimulationLinkDatum<SimNode> {
  kind: GraphEdge["kind"];
  source: SimNode | string;
  target: SimNode | string;
  /** A Link that closes draws as a filled flared stem, a sub-issue as a hollow taper: both paths. */
  shape?: SVGPathElement | SVGLineElement;
}

/** How far a node's fill reaches from its centre: where its edges end, so they tuck under the fill. */
const nodeRadius = (node: GraphNode, focused: boolean): number => (focused ? HUB_RADIUS : node.kind === "pr" ? PR_SIDE / 2 : NODE_RADIUS);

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
  /** The reader asked for less motion: the layout is settled to rest instead of spreading on screen. */
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const simulation = forceSimulation<SimNode>(nodes)
    .force("charge", forceManyBody<SimNode>().strength(-190))
    .force("link", forceLink<SimNode, SimEdge>(edges).id((node) => node.id).distance(80).strength(0.45))
    .force("collide", forceCollide<SimNode>((node) => nodeRadius(node, focused(node)) + 6))
    .force("x", forceX<SimNode>(width / 2).strength(0.02))
    .force("y", forceY<SimNode>(height / 2).strength(0.25))
    .force("center", forceCenter(width / 2, height / 2))
    .on("tick", tick);

  /** Point the layout at a canvas of this size. */
  function recentre(w: number, h: number): void {
    width = w;
    height = h;
    simulation
      .force("center", forceCenter(w / 2, h / 2))
      .force("x", forceX<SimNode>(w / 2).strength(0.02))
      .force("y", forceY<SimNode>(h / 2).strength(0.25));
  }

  /** The legend's pill covers the canvas's top-right: leave its height clear above the topmost node. */
  function legendRoom(): number {
    const legend = container.querySelector<HTMLElement>(".graph-legend");
    return (legend ? legend.offsetTop + legend.offsetHeight : 0) + GRAPH_GAP;
  }

  // The canvas fits its layout instead of a guess from the node count: once the nodes have spread
  // into it, their own vertical span (labels included) becomes its height, so the graph does not
  // float in empty bands. One fit per layout; a resize brings a new one.
  let fitted = false;
  function fit(): void {
    if (fitted) return;
    fitted = true;
    const laid = nodes.map((node) => ({ y: node.y ?? 0, radius: nodeRadius(node, focused(node)) }));
    container.style.setProperty("--graph-h", `${fittedHeight(laid, { top: legendRoom(), bottom: GRAPH_GAP })}px`);
    // On a short window the 60vh cap still wins: the layout recentres on the height the canvas has.
    const h = container.clientHeight;
    if (h && h !== height) recentre(width, h);
  }

  /** Draw the frame, and fit the canvas once the nodes have spread: about 30 ticks, half a second. */
  function tick(): void {
    draw();
    // Alpha falls from 1 to alphaMin over ~5 seconds; by 0.5 the span is already final, and fitting
    // here keeps the empty band off the screen instead of leaving it there until the simulation ends.
    if (!fitted && simulation.alpha() < 0.5) fit();
  }

  function draw(): void {
    for (const edge of edges) {
      const source = edge.source as SimNode;
      const target = edge.target as SimNode;
      const from = { x: source.x ?? 0, y: source.y ?? 0 };
      const to = { x: target.x ?? 0, y: target.y ?? 0 };
      const fromRadius = nodeRadius(source, focused(source));
      const toRadius = nodeRadius(target, focused(target));
      if (edge.shape instanceof SVGPathElement) {
        // A Closing Link is the app icon's flared stem; a sub-issue is a hollow taper, and the graph
        // points it from the parent, so the wide end shows which way it runs.
        const closes = edge.kind === "closing";
        edge.shape.setAttribute(
          "d",
          stemPath(
            from,
            to,
            { radius: fromRadius, half: closes ? CLOSING_HALF : SUB_ISSUE_PARENT_HALF, flared: closes },
            { radius: toRadius, half: closes ? CLOSING_HALF : SUB_ISSUE_CHILD_HALF, flared: closes },
          ),
        );
        continue;
      }
      if (!(edge.shape instanceof SVGLineElement)) continue;
      // A mention: a straight line from one boundary to the other, flaring into neither.
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length === 0) continue; // coincident nodes: no edge to draw
      const ux = dx / length;
      const uy = dy / length;
      edge.shape.setAttribute("x1", String(from.x + ux * fromRadius));
      edge.shape.setAttribute("y1", String(from.y + uy * fromRadius));
      edge.shape.setAttribute("x2", String(to.x - ux * toRadius));
      edge.shape.setAttribute("y2", String(to.y - uy * toRadius));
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
      node.text?.setAttribute("y", String(y + nodeRadius(node, focused(node)) + LABEL_GAP));
    }
  }

  // The simulation stays warm while a node is held, and the drop point becomes a pin.
  const dragNodes = drag<SVGCircleElement | SVGRectElement, SimNode>()
    .on("start", (event, node) => {
      if (!event.active) simulation.alphaTarget(0.3).restart();
      node.fx = node.x;
      node.fy = node.y;
      // The pointer is dragging, not hovering: no card until the node is dropped.
      suppressItemCard(true);
    })
    .on("drag", (event, node) => {
      node.fx = event.x;
      node.fy = event.y;
    })
    .on("end", (event) => {
      if (!event.active) simulation.alphaTarget(0);
      suppressItemCard(false);
    });

  for (const edge of edges) {
    const shape = document.createElementNS(SVG, edge.kind === "mention" ? "line" : "path");
    // The classes carry the styling (styles.ts): one rule draws the canvas and the legend swatches.
    shape.setAttribute("class", `edge ${edge.kind}`);
    edge.shape = shape;
    edgeLayer.append(shape);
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
    // The focus hub is marked by its size and ink; it wears no ring, and neither does any other
    // node, so the stem flares into the fill instead of stopping a pixel short of it.
    shape.style.fill = isFocus ? INK_COLOR : node.state ? STATE_COLOR[node.state] : "var(--muted)";
    shape.setAttribute("data-gh-item", node.id); // the delegated hover card (hover.ts) reads this
    shape.style.cursor = "grab";
    // A keyboard reaches every node: it is a link, named by the Item it opens. It is not wrapped in
    // an <a>, because d3-drag and the tick loop address these shapes by identity.
    shape.setAttribute("tabindex", "0");
    shape.setAttribute("role", "link");
    shape.setAttribute("aria-label", node.title ? `${node.repo}#${node.number} ${node.title}` : `${node.repo}#${node.number}`);
    const open = (): void => location.assign(`/item/${node.repo}/${node.number}`);
    shape.addEventListener("click", (event) => {
      // d3-drag suppresses the click that ends a drag, so a click here is a real click.
      if (!event.defaultPrevented) open();
    });
    shape.addEventListener("keydown", (event) => {
      // An SVG element's events are typed as plain Event: the key is on the KeyboardEvent.
      const key = (event as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      event.preventDefault(); // Space would scroll the page instead
      open();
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

  if (still) {
    // Alpha reaches alphaMin within 300 ticks by default: the layout the animation would end at,
    // reached before the first paint, with no timer left running.
    simulation.tick(300);
    simulation.stop();
  }
  draw();
  if (still) fit(); // the nodes are already spread, so the canvas takes its height now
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
    fitted = false; // a new layout: fit its height again as the layout settles
    recentre(w, h);
    simulation.alpha(0.3).restart();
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
