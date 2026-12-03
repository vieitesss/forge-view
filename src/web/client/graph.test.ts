import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { mountGraph } from "./graph.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const saved = { circle: globals["SVGCircleElement"], rect: globals["SVGRectElement"], observer: globals["ResizeObserver"] };

/** d3-timer's clock belongs to its module, not to one mount, and it reaches for `setTimeout` and
 * `setInterval` on every call: one fake owns the clock for this file, so no test sleeps on a real
 * timer and no frame fires between assertions. */
const clock = (() => {
  const queued: (() => void)[] = [];
  const timers = { setTimeout: globals["setTimeout"], setInterval: globals["setInterval"], clearTimeout: globals["clearTimeout"], clearInterval: globals["clearInterval"] };
  let id = 0;
  return {
    /** Take the globals over for as long as this file's tests run: a file `bun test -t` loads but
     * runs nothing in leaves the process's timers alone. */
    install(): void {
      globals["setTimeout"] = globals["setInterval"] = (run: () => void) => {
        queued.push(run);
        return ++id;
      };
      globals["clearTimeout"] = globals["clearInterval"] = () => {};
    },
    /** Run the frames queued so far, once each: the frame a real page would have drawn next. A
     * frame they queue in turn belongs to a page that is gone, so it is dropped. */
    next(): void {
      const due = queued.splice(0);
      for (const run of due) run();
      queued.length = 0;
    },
    restore(): void {
      Object.assign(globals, timers);
    },
  };
})();

afterEach(() => {
  // A mount stops its simulation before its frame comes due, so that frame is still queued: run it
  // here, with the page still in place, and every test starts from a clock with nothing pending.
  clock.next();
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

beforeAll(() => clock.install());
afterAll(() => clock.restore());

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

/** Mount `DATA` on a 600×360 canvas, at rest: a unit test needs the settled layout, not the
 * animation, and a stopped simulation is also one with no timer left running. */
const mount = (options: { reduce?: boolean } = { reduce: true }) => {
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

test("every node is a link a keyboard can reach, named by the Item it opens", () => {
  const { shapes } = mount({ reduce: true });

  expect(shapes.map((shape) => shape.attrs["data-gh-item"])).toEqual(["acme/app#1", "acme/app#2"]);
  expect(shapes.map((shape) => shape.attrs["tabindex"])).toEqual(["0", "0"]);
  expect(shapes.map((shape) => shape.attrs["role"])).toEqual(["link", "link"]);
  expect(shapes.map((shape) => shape.attrs["aria-label"])).toEqual(["acme/app#1 Fix the thing", "acme/app#2"]);
});

test("Enter and Space open the Item a node names, the way a click does", () => {
  const { shapes, assigned } = mount({ reduce: true });
  const [first] = shapes;

  shapes[1]?.fire("click");
  expect(assigned).toEqual(["/item/acme/app/2"]);

  expect(first?.fire("keydown", { key: "Enter" }).prevented).toBe(true);
  expect(first?.fire("keydown", { key: " " }).prevented).toBe(true);
  expect(first?.fire("keydown", { key: "a" }).prevented).toBe(false);
  expect(assigned).toEqual(["/item/acme/app/2", "/item/acme/app/1", "/item/acme/app/1"]);
});

test("under reduced motion the layout is at rest before the first paint", () => {
  const { container, shapes } = mount({ reduce: true });

  // The canvas is already fitted: the fit normally waits for the simulation to spread the nodes.
  expect((container as unknown as { style: { props: Record<string, string> } }).style.props["--graph-h"]).toMatch(/px$/);

  const before = shapes.map((shape) => [shape.attrs["cx"] ?? shape.attrs["x"], shape.attrs["cy"] ?? shape.attrs["y"]]);
  // The frame the mount left queued is the one a real page would draw next: a stopped simulation
  // draws nothing, while a running one moves its nodes.
  clock.next();
  const after = shapes.map((shape) => [shape.attrs["cx"] ?? shape.attrs["x"], shape.attrs["cy"] ?? shape.attrs["y"]]);
  expect(after).toEqual(before);
});
