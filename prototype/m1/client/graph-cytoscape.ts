// Candidate 1: Cytoscape.js. Registers a renderer factory on window.

import cytoscape from "cytoscape";
import type { GraphData } from "../src/domain.ts";
import { repoColor, type GraphHover, type GraphRenderer } from "./graph.ts";

const STYLE: cytoscape.CytoscapeOptions["style"] = [
  {
    selector: "node",
    style: {
      label: "data(label)",
      "font-size": 9,
      color: "#d9e0ea",
      "text-valign": "bottom",
      "text-halign": "center",
      "text-margin-y": 3,
      "background-color": (element: cytoscape.NodeSingular) => repoColor(String(element.data("repo"))),
      width: 16,
      height: 16,
      "border-width": 2,
      "border-color": "#0f1115",
    },
  },
  {
    selector: 'node[kind = "issue"]',
    style: { shape: "round-rectangle", width: 13, height: 13 },
  },
  {
    selector: 'node[state = "CLOSED"]',
    style: { "border-color": "#e0705a", "border-width": 2 },
  },
  {
    selector: 'node[state = "MERGED"]',
    style: { "border-color": "#b18ae0" },
  },
  {
    selector: "edge",
    style: {
      width: 1.4,
      "line-color": "#3a4553",
      "target-arrow-color": "#3a4553",
      "target-arrow-shape": "triangle",
      "arrow-scale": 0.7,
      "curve-style": "bezier",
    },
  },
  {
    selector: "edge[?closing]",
    style: { "line-color": "#e0705a", "target-arrow-color": "#e0705a", width: 2 },
  },
  { selector: "node:active", style: { "overlay-color": "#5aa9e6", "overlay-opacity": 0.2 } },
];

window.__forgeGraphRenderers = {
  ...(window.__forgeGraphRenderers ?? {}),
  cytoscape: (container: HTMLElement, hover: GraphHover): GraphRenderer => {
    const cy = cytoscape({
      container,
      elements: [],
      style: STYLE,
      wheelSensitivity: 0.2,
      layout: { name: "preset" },
    });
    cy.on("mouseover", "node", (event) => {
      const box = container.getBoundingClientRect();
      const position = event.renderedPosition;
      hover(event.target.id(), box.left + position.x, box.top + position.y);
    });
    cy.on("mouseout", "node", () => hover(null, 0, 0));
    let ready = false;
    return {
      update(data: GraphData) {
        cy.elements().remove();
        cy.add(data.nodes.map((node) => ({ data: { id: node.id, label: node.label, repo: node.repo, kind: node.kind, state: node.state, title: node.title } })));
        cy.add(
          data.edges.map((edge, index) => ({
            data: { id: `e${index}`, source: edge.source, target: edge.target, closing: edge.closing },
          })),
        );
        cy.layout({
          name: "cose",
          animate: ready,
          animationDuration: 260,
          fit: true,
          padding: 24,
          nodeRepulsion: () => 12000,
          idealEdgeLength: () => 90,
          numIter: 800,
        }).run();
        ready = true;
      },
      destroy() {
        cy.destroy();
      },
    };
  },
};
