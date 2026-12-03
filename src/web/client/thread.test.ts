import { afterEach, expect, jest, test } from "bun:test";

import type { ThreadCommand } from "../thread.ts";
import { follow, readMessage, refreshAgentPanel, send, settleBody, threadKey, type ThreadKeyContext } from "./thread.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  jest.useRealTimers();
  for (const name of ["fetch", "location", "sessionStorage", "getComputedStyle"]) delete globals[name];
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
const SWAP = "/api/agent-panel/acme/app/5";

/** What the panel route answers: the two pieces a load renders, as markup. */
const BUTTON = `<button type="button" class="thread-agent-button" data-thread-toggle>Agent</button>`;
const PANEL = `<aside class="agent-panel" id="agent-panel"></aside>`;

const parts = () => ({ ok: true, json: async () => ({ button: BUTTON, panel: PANEL }) });

/** A textarea as the swap reads and writes one: its text, its caret, its height and its focus. */
const textarea = (value: string, caret: [number, number] = [0, 0]) => {
  const button = { disabled: false };
  const box = {
    value,
    readOnly: false,
    button,
    selectionStart: caret[0],
    selectionEnd: caret[1],
    caret,
    focused: false,
    style: {} as Record<string, string>,
    scrollHeight: 26,
    offsetHeight: 26,
    clientHeight: 26,
    parentElement: { querySelector: (selector: string): unknown => (selector === "[data-thread-send]" ? button : null) },
    closest: (_selector: string): unknown => null,
    focus: () => {
      box.focused = true;
    },
    setSelectionRange: (start: number, end: number) => {
      box.caret = [start, end];
    },
  };
  return box;
};

/** The commands a panel carries, as the server renders them: their words and their routes. */
const asData = (commands: readonly ThreadCommand[]) =>
  commands.map((one) => ({
    dataset: { threadCommand: one.command, threadPost: one.path, ...(one.opens === undefined ? {} : { threadOpens: one.opens }) },
  }));

/**
 * A page holding the Agent Panel, with every part the swap touches: the panel and its composer, the
 * fold on the page, the title line's `.item-agents`, and the panel the server's answer parses into.
 */
function panelPage(options: { text?: string; caret?: [number, number]; focused?: boolean; folded?: boolean; state?: string; from?: string; thread?: string } = {}) {
  const thread = options.thread ?? THREAD;
  const old = textarea(options.text ?? "", options.caret);
  const fresh = textarea("", [0, 0]);
  const swapped: unknown[] = [];
  const parsed: string[] = [];
  let folded = options.folded ?? false;
  const host = {
    hasAttribute: () => folded,
    toggleAttribute: (_name: string, value: boolean) => void (folded = value),
    querySelectorAll: () => [] as unknown[],
  };
  const panel = {
    dataset: { threadSwap: SWAP, threadPoll: thread, threadState: options.from ?? "idle", threadStart: "open" },
    querySelector: (selector: string) => (selector === "[data-thread-input]" ? old : null),
    querySelectorAll: (selector: string) => (selector === "[data-thread-command]" ? asData(COMMANDS) : []),
    replaceWith: (element: unknown) => void swapped.push(element),
  };
  old.closest = (selector: string) => (selector === ".agent-panel" ? panel : null);
  const next = {
    dataset: { threadPoll: thread, threadState: options.state ?? "idle", threadStart: "open" },
    querySelector: (selector: string) => (selector === "[data-thread-input]" ? fresh : null),
    querySelectorAll: (selector: string) => (selector === "[data-thread-command]" ? asData(COMMANDS) : []),
  };
  // The swapped-in box is the one the page holds, so its panel is the one its state comes from.
  fresh.closest = (selector: string) => (selector === ".agent-panel" ? next : null);
  const agents = { innerHTML: "" };
  globals["getComputedStyle"] = () => ({ lineHeight: "21px", fontSize: "14px" });
  globals["document"] = {
    getElementById: (id: string) => (id === "item-page" ? host : id === "agent-panel" ? panel : null),
    querySelector: (selector: string) => (selector === ".item-agents" ? agents : null),
    querySelectorAll: () => [],
    createElement: () => ({
      firstElementChild: null as unknown,
      set innerHTML(value: string) {
        parsed.push(value);
        this.firstElementChild = next;
      },
    }),
    get activeElement() {
      return options.focused ? old : null;
    },
  };
  return { old, fresh, agents, parsed, swapped, folded: () => folded };
}

/** What the routes answer, each in turn: the last answer stands for every call after it. */
const scripted = (asked: string[], answers: Record<string, unknown[]>) => {
  globals["fetch"] = async (path: string) => {
    asked.push(path);
    const queue = answers[path] ?? [];
    return queue.length > 1 ? queue.shift() : (queue[0] ?? { ok: false });
  };
};

test("a poll the server cannot answer asks again, and a Thread that moved is swapped in place", async () => {
  jest.useFakeTimers();
  const page = panelPage({ state: "idle" });
  const asked: string[] = [];
  scripted(asked, { [THREAD]: [{ ok: false }, { ok: true, json: async () => ({ state: "idle" }) }], [SWAP]: [parts()] });
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };

  void follow(THREAD, "waiting");
  await flush();

  // The failed poll said nothing about the Thread: the page stays as it is, and the loop waits its beat.
  expect(asked).toEqual([THREAD]);
  expect(page.swapped).toEqual([]);

  jest.advanceTimersByTime(2000);
  await flush();

  // The Thread moved: the panel is read again, and the whole page is not.
  expect(asked).toEqual([THREAD, THREAD, SWAP]);
  expect(page.swapped).toHaveLength(1);
  expect(page.parsed).toEqual([PANEL]);
  expect(page.agents.innerHTML).toBe(BUTTON);
  expect(reloads).toEqual([]);
});

test("a swap the server refused changes nothing, and the poll that saw the move asks again", async () => {
  jest.useFakeTimers();
  const page = panelPage({ state: "idle" });
  const asked: string[] = [];
  scripted(asked, {
    [THREAD]: [{ ok: true, json: async () => ({ state: "waiting" }) }, { ok: true, json: async () => ({ state: "idle" }) }],
    [SWAP]: [{ ok: false }, parts()],
  });

  void follow(THREAD, "waiting");
  await flush();
  jest.advanceTimersByTime(2000);
  await flush();

  // The swap was refused: nothing went in, and the loop keeps asking rather than stopping there.
  expect(asked).toEqual([THREAD, THREAD, SWAP]);
  expect(page.swapped).toEqual([]);
  expect(page.parsed).toEqual([]);

  jest.advanceTimersByTime(2000);
  await flush();

  expect(asked).toEqual([THREAD, THREAD, SWAP, THREAD, SWAP]);
  expect(page.parsed).toEqual([PANEL]);
});

test("a swap the send did not cause keeps the composer's text, caret, focus and the page's fold", async () => {
  jest.useFakeTimers();
  const page = panelPage({ text: "half a question", caret: [4, 9], focused: true, folded: true, state: "idle" });
  const asked: string[] = [];
  scripted(asked, {
    [THREAD]: [{ ok: true, json: async () => ({ state: "waiting" }) }, { ok: true, json: async () => ({ state: "idle" }) }],
    [SWAP]: [parts()],
  });

  void follow(THREAD, "waiting");
  await flush();
  jest.advanceTimersByTime(2000);
  await flush();

  expect(page.swapped).toHaveLength(1);
  // The server renders the fold a load starts at; the page keeps the fold it has.
  expect(page.folded()).toBe(true);
  expect(page.fresh.value).toBe("half a question");
  expect(page.fresh.caret).toEqual([4, 9]);
  expect(page.fresh.focused).toBe(true);
});

test("a swap starts following the state the new panel is in", async () => {
  jest.useFakeTimers();
  panelPage({ state: "running" });
  const asked: string[] = [];
  scripted(asked, {
    [THREAD]: [{ ok: true, json: async () => ({ state: "waiting" }) }, { ok: true, json: async () => ({ state: "idle" }) }, { ok: true, json: async () => ({ state: "running" }) }],
    [SWAP]: [parts()],
  });

  void follow(THREAD, "waiting");
  await flush();
  jest.advanceTimersByTime(2000);
  await flush();

  // A run going is followed to its end, and the swap is what starts it.
  expect(asked).toEqual([THREAD, THREAD, SWAP, THREAD]);
});

test("swaps while the Thread runs leave one poll, not one per swap", async () => {
  jest.useFakeTimers();
  // A Thread of its own: a poll another test left running keeps its own path in the page's books.
  const own = "/api/thread/acme/app/6";
  panelPage({ state: "running", thread: own });
  const asked: string[] = [];
  scripted(asked, {
    [own]: [{ ok: true, json: async () => ({ state: "running" }) }],
    [SWAP]: [parts()],
  });

  void follow(own, "running");
  await flush();
  // An Agent Session ending mid-turn swaps the panel under the Thread's own poll, twice.
  await refreshAgentPanel();
  await refreshAgentPanel();
  await flush();
  asked.length = 0;

  jest.advanceTimersByTime(2000);
  await flush();

  // One Thread is one poll: the swaps add no loop of their own to the one already asking.
  expect(asked).toEqual([own]);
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

test("a command the Item carries, with words after it, is that command with words it never takes", () => {
  const said = readMessage("/update-pr-body and then some", COMMANDS);
  expect(said).toEqual({ kind: "extra", command: BODY_RUN });
  expect(readMessage("/update-pr-body please", COMMANDS)).toEqual({ kind: "extra", command: BODY_RUN });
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

/**
 * The composer as the client touches it: the box's textarea, the note under it and the send button,
 * with the commands the panel rendered as data.
 */
const composer = (text: string, commands: readonly ThreadCommand[] = COMMANDS) => {
  const note = { textContent: "" };
  const button = { disabled: false };
  const panel = {
    dataset: { threadPoll: THREAD, threadState: "idle" },
    querySelector: (selector: string) => (selector === ".thread-note" ? note : null),
    querySelectorAll: (selector: string) =>
      selector === "[data-thread-command]"
        ? commands.map((one) => ({
            dataset: {
              threadCommand: one.command,
              threadPost: one.path,
              ...(one.opens === undefined ? {} : { threadOpens: one.opens }),
            },
          }))
        : [],
  };
  const input = {
    value: text,
    readOnly: false,
    style: {} as Record<string, string>,
    scrollHeight: 26,
    offsetHeight: 26,
    clientHeight: 26,
    parentElement: { querySelector: (selector: string) => (selector === "[data-thread-send]" ? button : null) },
    closest: (selector: string) => (selector === ".agent-panel" ? panel : null),
  };
  globals["getComputedStyle"] = () => ({ lineHeight: "21px", fontSize: "14px" });
  return { input: input as unknown as HTMLTextAreaElement, note, button };
};

/** What the routes answer, and every call the page made, as "METHOD path". */
const answering = (asked: string[], answer: () => unknown) => {
  globals["fetch"] = async (path: string, init?: { method?: string }) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    return answer();
  };
};

test("/implement POSTs its route once and says where it opened", async () => {
  const { input, note } = composer("/implement");
  const asked: string[] = [];
  answering(asked, () => ({ ok: true, json: async () => ({ label: "work-278" }) }));

  await send(input);

  expect(asked).toEqual(["POST /api/implement/acme/app/5"]);
  expect(note.textContent).toBe("Opened in Rex: work-278, in /Users/owner/work/home");
});

test("a command that opened a session empties the box it was sent from", async () => {
  const { input } = composer("/implement");
  answering([], () => ({ ok: true, json: async () => ({ label: "work-278" }) }));

  await send(input);

  expect(input.value).toBe("");
  expect(input.readOnly).toBe(false);
});

test("/implement the server refused says why and keeps the words to try again", async () => {
  const { input, note } = composer("/implement");
  const asked: string[] = [];
  answering(asked, () => ({ ok: false, text: async () => "rex is not running" }));

  await send(input);

  expect(asked).toEqual(["POST /api/implement/acme/app/5"]);
  expect(note.textContent).toBe("rex is not running");
  expect(input.value).toBe("/implement");
  expect(input.readOnly).toBe(false);
});

test("a command with words after it says it takes none, and starts nothing", async () => {
  const { input, note } = composer("/update-pr-body please");
  const asked: string[] = [];
  answering(asked, () => ({ ok: true }));

  await send(input);

  expect(asked).toEqual([]);
  expect(note.textContent).toBe("/update-pr-body takes no text after it.");
  expect(input.value).toBe("/update-pr-body please");
});

test("a sent message swaps the Agent Panel in place instead of reloading the page", async () => {
  const page = panelPage({ text: "What does it add?" });
  const asked: string[] = [];
  scripted(asked, { [`${THREAD}/messages`]: [{ ok: true }], [SWAP]: [parts()] });
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };

  await send(page.old as unknown as HTMLTextAreaElement);

  expect(asked).toEqual([`${THREAD}/messages`, SWAP]);
  expect(page.parsed).toEqual([PANEL]);
  expect(page.agents.innerHTML).toBe(BUTTON);
  expect(reloads).toEqual([]);
  // The message went, so the swap never puts the sent words back in the composer.
  expect(page.fresh.value).toBe("");
});

test("a command that runs on the page swaps the panel too, and never the page", async () => {
  const page = panelPage({ text: "/update-pr-body" });
  const asked: string[] = [];
  scripted(asked, { [BODY_RUN.path]: [{ ok: true }], [SWAP]: [parts()] });
  const reloads: string[] = [];
  globals["location"] = { reload: () => reloads.push("reload") };

  await send(page.old as unknown as HTMLTextAreaElement);

  expect(asked).toEqual([BODY_RUN.path, SWAP]);
  expect(page.parsed).toEqual([PANEL]);
  expect(reloads).toEqual([]);
  // The command went: its words are not in the box the swap carries over.
  expect(page.fresh.value).toBe("");
});

test("a message or a command the server refused keeps its words and swaps nothing", async () => {
  const page = panelPage({ text: "What does it add?" });
  const asked: string[] = [];
  scripted(asked, { [`${THREAD}/messages`]: [{ ok: false, text: async () => "a turn is going" }], [SWAP]: [parts()] });

  await send(page.old as unknown as HTMLTextAreaElement);

  expect(asked).toEqual([`${THREAD}/messages`]);
  expect(page.old.value).toBe("What does it add?");
  expect(page.old.readOnly).toBe(false);
  expect(page.swapped).toEqual([]);
});

test("a Thread that is running takes the owner's words, and sending them waits", async () => {
  jest.useFakeTimers();
  // A Thread of its own: a poll another test left running keeps its own path in the page's books.
  const own = "/api/thread/acme/app/7";
  const page = panelPage({ text: "the next question", from: "running", state: "running", thread: own });
  const asked: string[] = [];
  scripted(asked, { [`${own}/messages`]: [{ ok: true }], [SWAP]: [parts()] });

  // A swap in the middle of the turn, the run answering: the words stay, and the button stays off.
  await refreshAgentPanel();
  expect(page.fresh.value).toBe("the next question");
  expect(page.fresh.button.disabled).toBe(true);

  // Enter sends nothing, in the box that was there and in the one the swap put in its place.
  await send(page.fresh as unknown as HTMLTextAreaElement);
  await send(page.old as unknown as HTMLTextAreaElement);

  expect(asked).not.toContain(`${own}/messages`);
  expect(page.fresh.value).toBe("the next question");
  expect(page.old.value).toBe("the next question");
});

test("the same words send once the turn is over", async () => {
  const page = panelPage({ text: "the next question", state: "idle" });
  const asked: string[] = [];
  scripted(asked, { [`${THREAD}/messages`]: [{ ok: true }], [SWAP]: [parts()] });

  await send(page.old as unknown as HTMLTextAreaElement);

  expect(asked).toEqual([`${THREAD}/messages`, SWAP]);
  // The message went, so the swap never puts the sent words back in the composer.
  expect(page.fresh.value).toBe("");
});

test("a message whose swap the server refused leaves the box open for the turn it started", async () => {
  jest.useFakeTimers();
  // A Thread of its own: a poll another test left running keeps its own path in the page's books.
  const own = "/api/thread/acme/app/8";
  const page = panelPage({ text: "what does it add?", state: "idle", thread: own });
  const asked: string[] = [];
  scripted(asked, {
    [`${own}/messages`]: [{ ok: true }],
    [SWAP]: [{ ok: false }],
    [own]: [{ ok: true, json: async () => ({ state: "running" }) }],
  });

  await send(page.old as unknown as HTMLTextAreaElement);
  await flush();

  // The message went and the swap did not: the box the turn runs past takes the owner's typing.
  expect(page.old.value).toBe("");
  expect(page.old.readOnly).toBe(false);
  expect(page.old.button.disabled).toBe(true);

  // The turn the message started is still what a send waits for, so the next words stay put.
  page.old.value = "and then?";
  await send(page.old as unknown as HTMLTextAreaElement);
  expect(asked.filter((one) => one === `${own}/messages`)).toHaveLength(1);
  expect(page.old.value).toBe("and then?");
});

test("a swap that ends the turn keeps the text, caret and focus typed while it ran", async () => {
  const page = panelPage({ text: "the next question", caret: [4, 9], focused: true, from: "running", state: "idle" });
  const asked: string[] = [];
  scripted(asked, { [`${THREAD}/messages`]: [{ ok: true }], [SWAP]: [parts()] });

  await refreshAgentPanel();

  // The turn ended under the owner's hands: what they typed, where the caret was, and the focus stay.
  expect(page.fresh.value).toBe("the next question");
  expect(page.fresh.caret).toEqual([4, 9]);
  expect(page.fresh.focused).toBe(true);
  expect(page.fresh.button.disabled).toBe(false);

  // And the turn being over, the same words send.
  await send(page.fresh as unknown as HTMLTextAreaElement);
  expect(asked).toEqual([SWAP, `${THREAD}/messages`, SWAP]);
});
