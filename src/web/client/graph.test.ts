import { afterEach, expect, test } from "bun:test";

import { mountGraph } from "./graph.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const saved = { circle: globals["SVGCircleElement"], rect: globals["SVGRectElement"], observer: globals["ResizeObserver"] };

afterEach(() => {
  for (const [key, value] of [
    ["document", undefined],
    ["location", undefined],
    ["matchMedia", undefined],
    ["SVGCircleElement", saved.circle],
    ["SVGRectElement", saved.rect],
    ["ResizeObserver", saved.observer],
  ] as const) {
    if (value === undefined) delete globals[key];
    else globals[key] = value;
  }
});

/** One SVG element, as much of it as mounting the graph touches. */
class FakeElement {
  attrs: Record<string, string> = {};
  style: Record<string, unknown> = {};
  children: FakeElement[] = [];
  listeners: Record<string, Array<(event: Record<string, unknown>) => void>> = {};
  text = "";
  prepended: FakeElement[] = [];
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }
  prepend(...nodes: FakeElement[]): void {
    this.prepended.push(...nodes);
  }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void): void {
    (this.listeners[type] ??= []).push(listener);
  }
  get textContent(): string {
    return this.text;
  }
  set textContent(value: string) {
    this.text = value;
  }
  /** Deliver `type` as the browser would, recording whether the handler claimed the event. */
  fire(type: string, event: Record<string, unknown> = {}): { prevented: boolean } {
    let prevented = false;
    const delivered = { defaultPrevented: false, preventDefault: () => (prevented = true), ...event };
    for (const listener of this.listeners[type] ?? []) listener(delivered);
    return { prevented };
  }
}
class FakeCircle extends FakeElement {}
class FakeRect extends FakeElement {}

const SVG = "http://www.w3.org/2000/svg";

/** The data the server ships: the focus Issue and a PR it mentions, no edges to draw. */
const DATA = {
  focus: "acme/app#1",
  nodes: [
    { id: "acme/app#1", repo: "acme/app", number: 1, kind: "issue" as const, state: "OPEN" as const, title: "Fix the thing" },
    { id: "acme/app#2", repo: "acme/app", number: 2, kind: "pr" as const, state: "OPEN" as const, title: "" },
  ],
  edges: [],
};

/** Mount `DATA` on a 600×360 canvas, under the reader's motion preference. */
const mount = (options: { reduce?: boolean } = {}) => {
  const created: FakeElement[] = [];
  const svgOf = { svg: FakeElement, g: FakeElement, circle: FakeCircle, rect: FakeRect, line: FakeElement, path: FakeElement, text: FakeElement };
  globals["SVGCircleElement"] = FakeCircle;
  globals["SVGRectElement"] = FakeRect;
  globals["ResizeObserver"] = class {
    observe(): void {}
    disconnect(): void {}
  };
  globals["document"] = {
    createElementNS: (namespace: string, tag: keyof typeof svgOf) => {
      expect(namespace).toBe(SVG);
      const made = new (svgOf[tag] ?? FakeElement)();
      created.push(made);
      return made;
    },
  };
  globals["matchMedia"] = (query: string) => ({ matches: options.reduce === true && query === "(prefers-reduced-motion: reduce)" });
  const assigned: string[] = [];
  globals["location"] = { assign: (url: string) => assigned.push(url) };

  const container = Object.assign(new FakeElement(), {
    clientWidth: 600,
    clientHeight: 360,
    querySelector: () => null,
    isConnected: true,
  }) as unknown as HTMLElement;
  const style = { props: {} as Record<string, string>, setProperty: (name: string, value: string) => (style.props[name] = value) };
  Object.assign(container, { style });

  mountGraph(container, DATA);

  const shapes = created.filter((element) => "data-gh-item" in element.attrs);
  return { container, shapes, assigned };
};

test("under reduced motion the layout is at rest before the first paint", async () => {
  const { container, shapes } = mount({ reduce: true });

  // The canvas is already fitted: the fit normally waits for the simulation to spread the nodes.
  expect((container as unknown as { style: { props: Record<string, string> } }).style.props["--graph-h"]).toMatch(/px$/);

  const before = shapes.map((shape) => [shape.attrs["cx"] ?? shape.attrs["x"], shape.attrs["cy"] ?? shape.attrs["y"]]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const after = shapes.map((shape) => [shape.attrs["cx"] ?? shape.attrs["x"], shape.attrs["cy"] ?? shape.attrs["y"]]);
  expect(after).toEqual(before);
});
