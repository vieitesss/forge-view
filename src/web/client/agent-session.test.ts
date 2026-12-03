import { afterEach, expect, test } from "bun:test";

import { installAgentSessions } from "./agent-session.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  for (const name of ["document", "location", "fetch"]) delete globals[name];
});

/** A macrotask flush: the status read's answer and the reload that follows land after it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const BODY = "/api/agent/pr-body/acme/busy/7";
const CONFLICT = "/api/agent/resolve-conflicts/acme/busy/7";

/** The smallest element the client touches: a click's target, the closest match, whether it went. */
interface Fake {
  dataset: Record<string, string>;
  gone: boolean;
  remove: () => void;
  closest: (selector: string) => Fake | null;
}

const element = (parts: Partial<Fake> = {}): Fake => {
  const node: Fake = {
    dataset: {},
    gone: false,
    remove: () => {
      node.gone = true;
    },
    closest: () => null,
    ...parts,
  };
  return node;
};

/** One run's turn in the conversation and the ✕ inside it. */
const turn = (path: string) => {
  const node = element({ dataset: { agentSession: path } });
  const dismiss = element({ closest: (selector) => (selector === "[data-agent-session]" ? node : null) });
  return { node, dismiss };
};

/** A document that remembers its listeners and hands back the running turns it was rendered with. */
const fakePage = (running: Fake[] = []) => {
  const listeners = new Map<string, (event: unknown) => void>();
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    querySelectorAll: (selector: string) => (selector === ".thread-run.running[data-agent-session]" ? running : []),
  };
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };
  return { listeners, reloads };
};

/** What the routes answer, keyed by "METHOD path"; every call is recorded the same way. */
const answering = (asked: string[], answers: Record<string, unknown>) => {
  globals["fetch"] = async (path: string, init?: { method?: string }) => {
    const call = `${init?.method ?? "GET"} ${path}`;
    asked.push(call);
    return answers[call];
  };
};

/** A click on one button: the delegated handler asks for every selector it knows. */
const clicked = (button: { selector: string; node: Fake }) => ({
  closest: (selector: string) => (selector === button.selector ? button.node : null),
});

test("a page rendered mid-run of a PR body run follows its turn without a click", async () => {
  const run = turn(BODY);
  const { listeners, reloads } = fakePage([run.node]);
  const asked: string[] = [];
  answering(asked, { [`GET ${BODY}`]: { ok: true, json: async () => ({ status: "done" }) } });

  installAgentSessions();
  listeners.get("DOMContentLoaded")?.(undefined);
  await settle();

  expect(asked).toEqual([`GET ${BODY}`]);
  expect(reloads).toEqual(["reload"]);
});

test("a page rendered mid-run of a conflict resolution follows that turn too", async () => {
  const run = turn(CONFLICT);
  const { listeners, reloads } = fakePage([run.node]);
  const asked: string[] = [];
  answering(asked, { [`GET ${CONFLICT}`]: { ok: true, json: async () => ({ status: "done" }) } });

  installAgentSessions();
  listeners.get("DOMContentLoaded")?.(undefined);
  await settle();

  expect(asked).toEqual([`GET ${CONFLICT}`]);
  expect(reloads).toEqual(["reload"]);
});

test("a finished turn starts nothing on its own: only a click reads a page again", async () => {
  const run = turn(BODY);
  const { listeners, reloads } = fakePage([]);
  const asked: string[] = [];
  answering(asked, {});

  installAgentSessions();
  listeners.get("DOMContentLoaded")?.(undefined);
  await settle();

  expect(asked).toEqual([]);
  expect(reloads).toEqual([]);
  expect(run.node.gone).toBe(false);
});

test("the ✕ dismisses a finished run and takes its turn away", async () => {
  const run = turn(BODY);
  const { listeners, reloads } = fakePage([]);
  const asked: string[] = [];
  answering(asked, { [`DELETE ${BODY}`]: { ok: true } });

  installAgentSessions();
  listeners.get("click")?.({ target: clicked({ selector: "[data-agent-dismiss]", node: run.dismiss }) });
  await settle();

  expect(asked).toEqual([`DELETE ${BODY}`]);
  expect(run.node.gone).toBe(true);
  expect(reloads).toEqual([]);
});

test("a run the server still calls running keeps its turn when the ✕ is refused", async () => {
  const run = turn(CONFLICT);
  const { listeners } = fakePage([]);
  const asked: string[] = [];
  answering(asked, { [`DELETE ${CONFLICT}`]: { ok: false, text: async () => "a resolve-conflicts run is still going for this pull request" } });

  installAgentSessions();
  listeners.get("click")?.({ target: clicked({ selector: "[data-agent-dismiss]", node: run.dismiss }) });
  await settle();

  expect(asked).toEqual([`DELETE ${CONFLICT}`]);
  expect(run.node.gone).toBe(false);
});
