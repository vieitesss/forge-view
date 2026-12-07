import { afterEach, expect, test } from "bun:test";

import { installTrack } from "./track.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedFetch = globalThis.fetch;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
  globalThis.fetch = savedFetch;
});

/** The request is fire-and-forget: a few microtasks let it reach the page before the assertions. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/** One Track button, as much of it as the handler touches. */
const button = (dataset: Record<string, string>) => {
  const it = {
    dataset,
    disabled: false,
    text: "Track",
    parentElement: { querySelector: (_selector: string) => null as { textContent: string } | null },
    get textContent() {
      return it.text;
    },
    set textContent(value: string) {
      it.text = value;
    },
  };
  return it;
};

/** What the route answers: a status and its body, or a body of words a 403/405 sends. */
const reply = (status: number, body: unknown) => ({
  status,
  json: async () => {
    if (typeof body === "string") throw new Error("plain text, never JSON");
    return body;
  },
});

/**
 * A page with one Track button and the note beside it, and the route's answer: `"hold"` leaves
 * the request out until the test answers it.
 */
const page = (status: number, body: unknown = {}, dataset: Record<string, string> = { track: "other/tool" }) => {
  let handler: ((event: unknown) => void) | null = null;
  globals["document"] = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "click") handler = listener;
    },
  };
  const location = { href: "" };
  globals["window"] = { location };
  const asked: string[] = [];
  let release: ((response: ReturnType<typeof reply>) => void) | null = null;
  globalThis.fetch = ((url: string, init: { method?: string }) => {
    asked.push(`${init.method} ${url}`);
    if (body === "hold") return new Promise<ReturnType<typeof reply>>((resolve) => (release = resolve));
    return Promise.resolve(reply(status, body));
  }) as unknown as typeof fetch;
  installTrack();
  expect(handler).not.toBeNull();
  const note = { textContent: "" };
  const pressed = button(dataset);
  pressed.parentElement = { querySelector: (selector: string) => (selector === "[data-track-error]" ? note : null) };
  return {
    pressed,
    note,
    location,
    asked,
    click: () => (handler as unknown as (event: unknown) => void)({ target: { closest: () => pressed } }),
    answer: (body: unknown) => release?.(reply(200, body)),
  };
};

test("a tracked repository opens the Item the query named, under GitHub's spelling", async () => {
  const { asked, location, click } = page(200, { repo: "PrefApp/Daggerverse" }, { track: "other/tool", trackNumber: "9" });

  click();
  await settle();

  expect(asked).toEqual(["POST /api/track/other/tool"]);
  expect(location.href).toBe("/item/PrefApp/Daggerverse/9");
});

test("a reference with no number opens the repository's page", async () => {
  const { location, click } = page(200, { repo: "PrefApp/Daggerverse" });

  click();
  await settle();

  expect(location.href).toBe("/repo/PrefApp/Daggerverse");
});

test("a repository GitHub does not know says why, where the button sits, and opens nothing", async () => {
  const { pressed, note, location, click } = page(404, { error: "other/tool not found, or you have no access" });

  click();
  await settle();

  expect(note.textContent).toBe("other/tool not found, or you have no access");
  expect(location.href).toBe("");
  // The button is put back, so a second try is a second request.
  expect(pressed.disabled).toBe(false);
  expect(pressed.textContent).toBe("Track");
});

test("GitHub being unreachable says why too", async () => {
  const { note, location, click } = page(502, { error: "Couldn't reach GitHub, try again" });

  click();
  await settle();

  expect(note.textContent).toBe("Couldn't reach GitHub, try again");
  expect(location.href).toBe("");
});

test("any other failure says GitHub could not be reached, never what came back", async () => {
  for (const status of [403, 405, 500]) {
    const { note, location, click } = page(status, "forbidden");

    click();
    await settle();

    expect(note.textContent).toBe("Couldn't reach GitHub, try again");
    expect(location.href).toBe("");
  }
});

test("a request that never reaches the server is the same failure", async () => {
  const { note, location, click } = page(200, "hold");
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  click();
  await settle();

  expect(note.textContent).toBe("Couldn't reach GitHub, try again");
  expect(location.href).toBe("");
});

test("while the request is out the button is disabled and says so", async () => {
  const { pressed, location, click, answer } = page(200, "hold");

  click();
  await settle();

  expect(pressed.disabled).toBe(true);
  expect(pressed.textContent).toBe("Tracking…");
  expect(location.href).toBe("");

  answer({ repo: "acme/app" });
  await settle();

  expect(location.href).toBe("/repo/acme/app");
});
