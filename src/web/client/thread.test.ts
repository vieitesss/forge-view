import { afterEach, expect, jest, test } from "bun:test";

import type { ThreadCommand } from "../thread.ts";
import { follow, readMessage, settleBody, threadKey, type ThreadKeyContext } from "./thread.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  jest.useRealTimers();
  for (const name of ["fetch", "location", "sessionStorage"]) delete globals[name];
});

/** Enough microtask turns for a poll's answer and what follows it to land. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<ThreadKeyContext> = {}) =>
  threadKey({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    composing: false,
    repeat: false,
    typing: false,
    ...overrides,
  });

test("⌘⇧K folds the panel from anywhere, a text field included", () => {
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("k", { metaKey: true, shiftKey: true, typing: true })).toBe(true);
});

test("Ctrl+Shift+K folds it off macOS", () => {
  expect(press("k", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("uppercase K, as Shift types it, folds it on either modifier", () => {
  expect(press("K", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("K", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("a bare k types instead", () => {
  expect(press("k")).toBe(false);
  expect(press("k", { metaKey: true })).toBe(false);
});

test("\\ folds the panel outside a field and types inside one", () => {
  expect(press("\\")).toBe(true);
  expect(press("\\", { typing: true })).toBe(false);
});

test("Alt, a hold and a composition are not the panel's keys", () => {
  expect(press("k", { metaKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, composing: true })).toBe(false);
  expect(press("\\", { repeat: true })).toBe(false);
  expect(press("\\", { ctrlKey: true })).toBe(false);
  expect(press("\\", { altKey: true })).toBe(false);
});

test("another key does nothing", () => {
  expect(press("j", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("h", { metaKey: true, shiftKey: true })).toBe(false);
});

const THREAD = "/api/thread/acme/app/5";

test("a poll the server cannot answer reads nothing again, and the next one asks at the same interval", async () => {
  jest.useFakeTimers();
  const asked: string[] = [];
  const answers: unknown[] = [{ ok: false }, { ok: true, json: async () => ({ state: "idle" }) }];
  globals["fetch"] = async (path: string) => {
    asked.push(path);
    return answers[Math.min(asked.length, answers.length) - 1];
  };
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };

  void follow(THREAD, "waiting");
  await flush();

  // The failed poll said nothing about the Thread: no reload, and the loop is waiting its beat.
  expect(asked).toEqual([THREAD]);
  expect(reloads).toEqual([]);

  jest.advanceTimersByTime(2000);
  await flush();

  // Only the poll that found the Thread moved reads the page again.
  expect(asked).toEqual([THREAD, THREAD]);
  expect(reloads).toEqual(["reload"]);
});

test("a load opens at the newest turn, and a reader's place up the history survives it", () => {
  const store = new Map<string, string>();
  globals["sessionStorage"] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  const scrolled: Array<() => void> = [];
  const body = {
    scrollTop: 0,
    scrollHeight: 900,
    clientHeight: 300,
    addEventListener: (type: string, handler: () => void) => {
      if (type === "scroll") scrolled.push(handler);
    },
  };
  const panel = () =>
    ({
      dataset: { thread: "acme/app#5" },
      querySelector: (selector: string) => (selector === ".thread-body" ? body : null),
    }) as unknown as HTMLElement;
  const scroll = (): void => {
    for (const one of scrolled) one();
  };
  const key = "forge-thread-scroll:acme/app#5";

  settleBody(panel());
  expect(body.scrollTop).toBe(900); // the newest turn, as a chat opens

  // The owner goes up the history: the place is kept for the load the next poll causes.
  body.scrollTop = 400;
  scroll();
  expect(store.get(key)).toBe("400");

  // A fresh page renders the conversation at its top, and the load puts the reader back.
  body.scrollTop = 0;
  settleBody(panel());
  expect(body.scrollTop).toBe(400);

  // Back at the newest turn there is nothing to keep.
  body.scrollTop = 600;
  scroll();
  expect(store.has(key)).toBe(false);
});

/** The commands one Item's panel carries: its body run, and the manager for its issue. */
const BODY_RUN: ThreadCommand = { command: "/update-pr-body", path: "/api/agent/pr-body/acme/app/5" };
const IMPLEMENT: ThreadCommand = { command: "/implement", path: "/api/implement/acme/app/5", opens: "/Users/owner/work/home" };
const COMMANDS: ThreadCommand[] = [BODY_RUN, IMPLEMENT];

test("a message that is exactly one of the Item's commands is that command", () => {
  expect(readMessage("/update-pr-body", COMMANDS)).toEqual({ kind: "command", command: BODY_RUN });
  // The whole message, so only the field's own spaces around it are trimmed.
  expect(readMessage("  /implement ", COMMANDS)).toEqual({ kind: "command", command: IMPLEMENT });
});

test("a command the Item carries, with words after it, is not that command", () => {
  const said = readMessage("/update-pr-body and then some", COMMANDS);
  expect(said).toEqual({ kind: "unknown", name: "/update-pr-body" });
});

test("an unknown word, or one this Item does not carry, is answered here", () => {
  expect(readMessage("/nope", COMMANDS)).toEqual({ kind: "unknown", name: "/nope" });
  // Handoff is not built yet, so an Item carries none: typing it starts nothing.
  expect(readMessage("/handoff", COMMANDS)).toEqual({ kind: "unknown", name: "/handoff" });
  expect(readMessage("/handoff", [])).toEqual({ kind: "unknown", name: "/handoff" });
});

test("anything else is words for the Thread", () => {
  expect(readMessage("What does it add?", COMMANDS)).toEqual({ kind: "text" });
  expect(readMessage("what about /update-pr-body", COMMANDS)).toEqual({ kind: "text" });
});
