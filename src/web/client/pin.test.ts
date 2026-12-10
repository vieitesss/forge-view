import { afterEach, expect, test } from "bun:test";

import { installPin, isPinKey, type PinKeyContext } from "./pin.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedFetch = globalThis.fetch;

afterEach(() => {
  delete globals["document"];
  globalThis.fetch = savedFetch;
});

/** The writes are fire-and-forget: a few microtasks let them reach the button and the toast. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/* ---------- the p key's decision, on its own ---------- */

/** One keydown, with every key at its quiet default. */
const pressed = (key: string, overrides: Partial<PinKeyContext> = {}): PinKeyContext => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  textEntry: false,
  searchOpen: false,
  composing: false,
  repeat: false,
  ...overrides,
});

test("a bare p toggles the pin, lowercase as typed or uppercase with Shift", () => {
  expect(isPinKey(pressed("p"))).toBe(true);
  expect(isPinKey(pressed("P"))).toBe(true);
});

test("another letter, or a p holding a modifier, is not this shortcut", () => {
  expect(isPinKey(pressed("o"))).toBe(false);
  expect(isPinKey(pressed("p", { metaKey: true }))).toBe(false);
  expect(isPinKey(pressed("p", { ctrlKey: true }))).toBe(false);
  expect(isPinKey(pressed("p", { altKey: true }))).toBe(false);
});

test("a p typed into a field, or under the open Search picker, is text", () => {
  expect(isPinKey(pressed("p", { textEntry: true }))).toBe(false);
  expect(isPinKey(pressed("p", { searchOpen: true }))).toBe(false);
});

test("a key pressed mid-composition, or held down, does not toggle the pin", () => {
  expect(isPinKey(pressed("p", { composing: true }))).toBe(false);
  expect(isPinKey(pressed("p", { repeat: true }))).toBe(false);
});

/* ---------- as much of the page as the handlers touch ---------- */

/** A button: the data it carries and the state the server rendered it in. */
interface Button {
  dataset: Record<string, string>;
  disabled: boolean;
  pressed: string;
  title: string;
  textContent: string;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
}

const button = (data: Record<string, string>, pinned = false): Button => {
  const it: Button = {
    dataset: data,
    disabled: false,
    pressed: pinned ? "true" : "false",
    title: pinned ? "Unpin from home" : "Pin to home",
    textContent: pinned ? "Pinned" : "Pin",
    setAttribute: (name, value) => {
      if (name === "aria-pressed") it.pressed = value;
    },
    getAttribute: (name) => (name === "aria-pressed" ? it.pressed : null),
  };
  return it;
};

/** A click landing on `control`, which the handler finds by `selector`: everything else misses. */
const clicking = (selector: string, control: unknown) => ({ closest: (asked: string) => (asked === selector ? control : null) });

/** One row of Home, as much of it as an unpin touches: it leaves, and it knows its section. */
interface Row {
  removed: boolean;
  closest: (selector: string) => unknown;
  remove: () => void;
}

/** A part of Home that holds rows — one repository's section, or the group under its label — with
 * the rows still in it, and whether it has left the page. */
interface Holder {
  rows: Row[];
  removed: boolean;
  querySelector: (selector: string) => Row | null;
  remove: () => void;
}

const holding = (): Holder => {
  const it: Holder = {
    rows: [],
    removed: false,
    querySelector: (selector) => (selector === ".pr-row" ? (it.rows.find((row) => !row.removed) ?? null) : null),
    remove: () => {
      it.removed = true;
    },
  };
  return it;
};

/** One section of Home, and the group that holds the `Pinned Issues` label and the rows under it. */
interface Section extends Holder {
  pins: Holder;
}

const section = (): Section => {
  const it = holding() as Section;
  it.pins = holding();
  return it;
};

/** One Pinned Issue's row, inside its section and inside that section's group, with the Unpin button
 * the server rendered on it. */
const rowIn = (home: Section, number: number): { row: Row; unpin: unknown } => {
  const { pins } = home;
  const row: Row = {
    removed: false,
    closest: (selector) => (selector === "[data-repo]" ? home : selector === "[data-pin-group]" ? pins : null),
    remove: () => {
      row.removed = true;
    },
  };
  const unpin = { dataset: { unpin: `acme/app#${number}` }, disabled: false, closest: (selector: string) => (selector === ".pr-row" ? row : null) };
  home.rows.push(row);
  pins.rows.push(row);
  return { row, unpin };
};

/** One In-flight PR's row: it holds no Unpin button, so no unpin ever takes it. */
const prIn = (home: Section): Row => {
  const row: Row = {
    removed: false,
    closest: () => null,
    remove: () => {
      row.removed = true;
    },
  };
  home.rows.push(row);
  return row;
};

/** What the pin route answers, as the client reads it: a status with a body, or a network that went away. */
interface Answer {
  ok?: boolean;
  status?: number;
  body?: string;
  throws?: boolean;
}

/** One page: the document reads these handlers make, and the pin route answering `answers` in order. */
const page = (options: { pin?: Button; answers?: Answer[] } = {}) => {
  const answers = [...(options.answers ?? [{ ok: true }])];
  const writes: string[] = [];
  const sections: Section[] = [];
  const empty = { textContent: "", dataset: { empty: "" } as Record<string, string> };
  const search = { open: false };
  /** The page's toast, once `showToast` has made one: its message is what the owner saw. */
  const toasts: Array<{ role: string; textContent: string }> = [];
  let click: ((event: unknown) => void) | null = null;
  let keydown: ((event: unknown) => void) | null = null;
  globals["document"] = {
    body: { append: () => {} },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "click") click = listener;
      if (type === "keydown") keydown = listener;
    },
    getElementById: (id: string) => (id === "home-empty" ? empty : id === "search-modal" ? search : id === "toast" ? (toasts[0] ?? null) : null),
    querySelector: (selector: string) =>
      selector === "button[data-pin]" ? (options.pin ?? null) : selector === "[data-repo]" ? (sections.find((it) => !it.removed) ?? null) : null,
    createElement: () => {
      const toast = {
        role: "",
        textContent: "",
        setAttribute: (name: string, value: string) => {
          if (name === "role") toast.role = value;
        },
        append: () => {},
        remove: () => {},
      };
      toasts.push(toast);
      return toast;
    },
  };
  globalThis.fetch = (async (path: string, init?: { method?: string }) => {
    writes.push(`${init?.method ?? "GET"} ${path}`);
    const answer = answers.shift() ?? { ok: true };
    if (answer.throws) throw new Error("the network went away");
    return { ok: answer.ok ?? false, status: answer.status ?? 0, text: async () => answer.body ?? "" };
  }) as unknown as typeof fetch;
  installPin();
  expect(click).not.toBeNull();
  expect(keydown).not.toBeNull();
  return {
    sections,
    empty,
    search,
    writes,
    /** What the page's toast last said: null while it said nothing. */
    said: () => toasts[0]?.textContent ?? null,
    click: (target: unknown) => (click as unknown as (event: unknown) => void)({ target }),
    /** One keydown, `p` with nothing held unless the test says otherwise. */
    press: (event: Record<string, unknown> = {}) =>
      (keydown as unknown as (event: unknown) => void)({ key: "p", metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, repeat: false, target: null, ...event }),
  };
};

/* ---------- the Issue page's toggle ---------- */

test("a click pins the Issue and a second click unpins it", async () => {
  const pin = button({ pin: "acme/app#12" });
  const made = page({ pin });

  made.click(clicking("button[data-pin]", pin));
  await settle();

  expect(made.writes).toEqual(["POST /api/pin/acme/app/12"]);
  expect(pin.pressed).toBe("true");
  expect(pin.textContent).toBe("Pinned");
  expect(pin.title).toBe("Unpin from home");
  expect(pin.disabled).toBe(false);
  expect(made.said()).toBeNull();

  made.click(clicking("button[data-pin]", pin));
  await settle();

  expect(made.writes).toEqual(["POST /api/pin/acme/app/12", "DELETE /api/pin/acme/app/12"]);
  expect(pin.pressed).toBe("false");
  expect(pin.title).toBe("Pin to home");
});

test("a refused pin says the route's sentence and leaves the toggle as it was", async () => {
  const pin = button({ pin: "acme/app#12" });
  const made = page({ pin, answers: [{ ok: false, status: 409, body: "A closed Issue cannot be pinned" }] });

  made.click(clicking("button[data-pin]", pin));
  await settle();

  expect(made.said()).toBe("A closed Issue cannot be pinned");
  expect(pin.pressed).toBe("false");
  expect(pin.title).toBe("Pin to home");
  expect(pin.disabled).toBe(false);
});

test("a 403, or a network that never answered, says the page's own words instead", async () => {
  const pin = button({ pin: "acme/app#12" });
  const forbidden = page({ pin, answers: [{ ok: false, status: 403, body: "forbidden" }] });
  forbidden.click(clicking("button[data-pin]", pin));
  await settle();
  expect(forbidden.said()).toBe("Could not pin the Issue");

  const gone = page({ pin, answers: [{ throws: true }] });
  gone.click(clicking("button[data-pin]", pin));
  await settle();
  expect(gone.said()).toBe("Could not pin the Issue");
});

/* ---------- the p key ---------- */

test("the p key toggles the page's Pin toggle, and a key that is not a shortcut leaves it alone", async () => {
  const pin = button({ pin: "acme/app#12" });
  const made = page({ pin });

  made.press();
  await settle();

  expect(made.writes).toEqual(["POST /api/pin/acme/app/12"]);
  expect(pin.pressed).toBe("true");
  expect(made.said()).toBeNull();

  // In a field, mid-composition, held down, with a modifier, and under the open Search picker.
  made.press({ target: { closest: () => ({}) } });
  made.press({ isComposing: true });
  made.press({ keyCode: 229 });
  made.press({ repeat: true });
  made.press({ metaKey: true });
  made.search.open = true;
  made.press();
  await settle();

  expect(made.writes).toHaveLength(1);
});

test("a page with no Pin toggle has nothing for the p key to press", async () => {
  const made = page();

  made.press();
  await settle();

  expect(made.writes).toEqual([]);
});

/* ---------- Home's Unpin button ---------- */

test("unpinning takes the row, then its emptied section, then Home's own line of words", async () => {
  const made = page();
  const home = section();
  made.sections.push(home);
  // What the server writes on Home's empty line, which the client reads off the page.
  made.empty.dataset["empty"] = "No In-flight PRs or Pinned Issues in any Tracked Repository.";
  const older = rowIn(home, 11);
  const newer = rowIn(home, 12);

  made.click(clicking("button[data-unpin]", older.unpin));
  await settle();

  expect(made.writes).toEqual(["DELETE /api/pin/acme/app/11"]);
  expect(older.row.removed).toBe(true);
  // One row is left, so the section stays and Home still has something to show.
  expect(home.removed).toBe(false);
  expect(made.empty.textContent).toBe("");

  made.click(clicking("button[data-unpin]", newer.unpin));
  await settle();

  expect(newer.row.removed).toBe(true);
  expect(home.removed).toBe(true);
  expect(made.empty.textContent).toBe("No In-flight PRs or Pinned Issues in any Tracked Repository.");
});

test("unpinning a group's last Pinned Issue takes its label and leaves the In-flight rows", async () => {
  const made = page();
  const home = section();
  made.sections.push(home);
  const pr = prIn(home);
  const pinned = rowIn(home, 12);

  made.click(clicking("button[data-unpin]", pinned.unpin));
  await settle();

  expect(pinned.row.removed).toBe(true);
  // The `Pinned Issues` label sat with its rows: the group leaves once it names nothing.
  expect(home.pins.removed).toBe(true);
  // The In-flight PR row is still there, and so is the section that holds it.
  expect(pr.removed).toBe(false);
  expect(home.removed).toBe(false);
  expect(made.empty.textContent).toBe("");
});

test("a refused unpin keeps the row and section and says the route's sentence", async () => {
  const made = page({ answers: [{ ok: false, status: 404, body: "This Issue is not known yet" }] });
  const home = section();
  made.sections.push(home);
  const pinned = rowIn(home, 12);

  made.click(clicking("button[data-unpin]", pinned.unpin));
  await settle();

  expect(made.writes).toEqual(["DELETE /api/pin/acme/app/12"]);
  expect(pinned.row.removed).toBe(false);
  expect(home.removed).toBe(false);
  expect(made.said()).toBe("This Issue is not known yet");
});
