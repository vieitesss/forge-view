import { afterEach, expect, test } from "bun:test";

import { installImplement } from "./implement.ts";

const globals = globalThis as unknown as Record<string, unknown>;
afterEach(() => {
  for (const name of ["document", "fetch"]) delete globals[name];
});

/** A macrotask flush: the POST's answer and the line it writes land after it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const PATH = "/api/implement/acme/app/7";

/** The smallest element the client touches: a click's target, its closest match, the words it writes. */
interface Fake {
  dataset: Record<string, string>;
  disabled: boolean;
  className: string;
  textContent: string;
  children: Fake[];
  closest: (selector: string) => Fake | null;
  querySelector: (selector: string) => Fake | null;
  replaceChildren: (child: Fake) => void;
  setAttribute: (name: string, value: string) => void;
}

const element = (parts: Partial<Fake> = {}): Fake => {
  const node: Fake = {
    dataset: {},
    disabled: false,
    className: "",
    textContent: "",
    children: [],
    closest: () => null,
    querySelector: () => null,
    replaceChildren: (child) => {
      node.children = [child];
    },
    setAttribute: () => {},
    ...parts,
  };
  return node;
};

/** The verb's confirm step with its Run button and the error line beside it, wired as the page is. */
const confirmStep = () => {
  const error = element();
  const step = element({ querySelector: (selector) => (selector === ".agent-error" ? error : null) });
  const run = element({
    dataset: { implement: PATH },
    closest: (selector) => (selector === ".agent-confirm" ? step : selector === "button[data-implement]" ? run : null),
  });
  return { run, step, error };
};

/** A document that remembers its listeners and makes the one element the client builds. */
const fakePage = () => {
  const listeners = new Map<string, (event: unknown) => void>();
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    createElement: () => element(),
  };
  return {
    /** One click on `target`, as the browser dispatches it. */
    click: (target: Fake) => listeners.get("click")?.({ target }),
  };
};

/** A route that answers with `status` and `body`, recording the one call it was given. */
const answering = (asked: string[], status: number, body: string) => {
  globals["fetch"] = async (path: string, init?: { method?: string }) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    return new Response(body, { status });
  };
};

test("confirming opens the manager and leaves one line saying which session holds it", async () => {
  const page = fakePage();
  const asked: string[] = [];
  answering(asked, 200, JSON.stringify({ label: "work_home" }));
  const { run, step } = confirmStep();
  installImplement();

  page.click(run);
  await settle();

  expect(asked).toEqual([`POST ${PATH}`]);
  expect(run.disabled).toBe(true);
  expect(step.children).toHaveLength(1);
  expect(step.children[0]?.className).toBe("implement-opened");
  expect(step.children[0]?.textContent).toBe("Opened in Rex: work_home");
});

test("a refused confirm says why in the step and leaves the button to try again", async () => {
  const page = fakePage();
  answering([], 502, "rex is not running");
  const { run, step, error } = confirmStep();
  installImplement();

  page.click(run);
  await settle();

  expect(error.textContent).toBe("rex is not running");
  expect(run.disabled).toBe(false);
  expect(step.children).toHaveLength(0);
});
