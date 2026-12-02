import { afterEach, expect, test } from "bun:test";

import { installAgentSessions } from "./agent-session.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  for (const name of ["document", "location", "fetch"]) delete globals[name];
});

/** A macrotask flush: the status read's answer and the reload that follows land after it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface FakeNote {
  textContent: string;
  className: string;
}

interface FakeButton {
  dataset: Record<string, string>;
  disabled: boolean;
  textContent: string;
  closest: (selector: string) => { querySelector: (selector: string) => FakeNote | null } | null;
}

const BODY = "/api/agent/pr-body/acme/busy/7";
const CONFLICT = "/api/agent/resolve-conflicts/acme/busy/7";

/** The page's one button and the status line beside it; `running` is the server's render. */
const page = (label: string, path = BODY, running = false) => {
  const note: FakeNote = { textContent: "", className: "agent-session-status" };
  const button: FakeButton = {
    dataset: { agentSession: path, agentRunning: "Updating PR body…" },
    disabled: running,
    textContent: label,
    closest: () => ({ querySelector: () => note }),
  };
  return { button, note };
};

/** A document that remembers its listeners and hands back the page's disabled button. */
const fakePage = (button: FakeButton | null) => {
  const listeners = new Map<string, (event: unknown) => void>();
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    querySelector: (selector: string) =>
      selector === "button[data-agent-session][disabled]" && button?.disabled ? button : null,
  };
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };
  const asked: string[] = [];
  return { listeners, reloads, asked };
};

/** What the routes answer: the status of a run, and nothing from the click that starts one. */
const answering = (asked: string[], answers: Record<string, unknown>) => {
  globals["fetch"] = async (path: string) => {
    asked.push(path);
    return answers[path];
  };
};

test("a page rendered mid-run follows the session without a click, so its result still shows", async () => {
  const { button } = page("Updating PR body…", BODY, true);
  const { listeners, reloads, asked } = fakePage(button);
  answering(asked, { [BODY]: { ok: true, json: async () => ({ status: "done" }) } });

  installAgentSessions();
  listeners.get("DOMContentLoaded")?.(undefined);
  await settle();

  expect(asked).toEqual([BODY]);
  expect(reloads).toEqual(["reload"]);
});

test("a page rendered mid-run of a conflict resolution follows that run too", async () => {
  const { button } = page("Resolving conflicts…", CONFLICT, true);
  const { listeners, reloads, asked } = fakePage(button);
  answering(asked, { [CONFLICT]: { ok: true, json: async () => ({ status: "done" }) } });

  installAgentSessions();
  listeners.get("DOMContentLoaded")?.(undefined);
  await settle();

  expect(asked).toEqual([CONFLICT]);
  expect(reloads).toEqual(["reload"]);
});

test("a button the server rendered as idle starts nothing until it is clicked", async () => {
  const { button } = page("Update PR body");
  const { reloads, asked } = fakePage(button);
  answering(asked, {});

  installAgentSessions();
  await settle();

  expect(asked).toEqual([]);
  expect(reloads).toEqual([]);
});

test("a run that could not start puts the button's own words back, with the reason inline", async () => {
  // The label is the server's render: the client repeats none of it.
  const { button, note } = page("Rephrase the body");
  const { listeners, asked } = fakePage(button);
  answering(asked, { [BODY]: { ok: false, text: async () => "no PR body to write" } });

  installAgentSessions();
  listeners.get("click")?.({ target: { closest: () => button } });
  await settle();

  expect(button.textContent).toBe("Rephrase the body");
  expect(button.disabled).toBe(false);
  expect(note.textContent).toBe("no PR body to write");
  expect(note.className).toBe("agent-session-status failed");
});
