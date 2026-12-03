import { afterEach, expect, test } from "bun:test";

import { authorMarkup, avatarMarkup, avatarName, installAvatarFallback } from "./avatar.ts";
import { cardMeta } from "./hover.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
});

type Handler = (event: { target: unknown }) => void;

/** A document that only hands out its listeners, so the handler can be driven by hand. */
const listened = (): Array<{ type: string; handler: Handler; capture: boolean }> => {
  const listeners: Array<{ type: string; handler: Handler; capture: boolean }> = [];
  globals["document"] = {
    addEventListener: (type: string, handler: Handler, capture: boolean) => listeners.push({ type, handler, capture }),
  };
  installAvatarFallback();
  return listeners;
};

test("a login GitHub has no picture for becomes the name in the avatar's slot", () => {
  expect(String(avatarName("github-actions"))).toBe(`<span class="avatar-name" title="github-actions">github-actions</span>`);
});

test("a name in the avatar's slot is escaped", () => {
  expect(String(avatarName(`a"b<c`))).toBe(`<span class="avatar-name" title="a&quot;b&lt;c">a&quot;b&lt;c</span>`);
});

test("a broken img.avatar is swapped for the name while other images are left alone", () => {
  const listeners = listened();

  expect(listeners.map(({ type, capture }) => [type, capture])).toEqual([["error", true]]);

  const broken = { alt: "github-actions", classList: { contains: (name: string) => name === "avatar" }, outerHTML: "" };
  listeners[0]!.handler({ target: broken });
  expect(broken.outerHTML).toBe(`<span class="avatar-name" title="github-actions">github-actions</span>`);

  const untouched = { alt: "logo", classList: { contains: () => false }, outerHTML: "" };
  listeners[0]!.handler({ target: untouched });
  expect(untouched.outerHTML).toBe("");
});

test("the client's avatar markup percent-encodes the login like the server's", () => {
  expect(String(avatarMarkup("a/b"))).toContain(`src="https://github.com/a%2Fb.png?size=40"`);
  expect(String(avatarMarkup("a?x=1#y"))).toContain(`src="https://github.com/a%3Fx%3D1%23y.png?size=40"`);
});

test("an author slot is the avatar, or ghost text when there is no author", () => {
  expect(String(authorMarkup("alice"))).toContain(`alt="alice" title="alice"`);
  expect(String(authorMarkup(null))).toBe("ghost");
});

test("the hover card's metadata line carries the author's avatar", () => {
  const summary = { repo: "acme/app", number: 7, kind: "pr" as const, title: "Fix it", state: "OPEN" as const, isDraft: false, author: "alice", body: "" };

  expect(String(cardMeta(summary))).toContain(`<img class="avatar" src="https://github.com/alice.png?size=40" alt="alice" title="alice"`);
  expect(String(cardMeta({ ...summary, author: null }))).toContain("ghost");
});
