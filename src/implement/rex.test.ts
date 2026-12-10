import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeRex, rexMethods as methods, rexPayload as payload } from "./fake-rex.ts";
import { directoryFor, implementationFor, openImplementation, sessionLabel, windowLabel, type RexRunner } from "./rex.ts";

/** The owner's home in the pure rules: nothing here reads the machine running the tests. */
const HOME = "/Users/owner";

/** A filesystem holding only these directories. */
const holding = (...paths: string[]) => (path: string) => paths.includes(path);

/** Every home the rex tests created, so each one is removed when its test ends. */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A real home directory holding these directories, so the rule is read off a filesystem. */
const homeWith = (...paths: string[]): string => {
  const home = mkdtempSync(join(tmpdir(), "forge-view-implement-"));
  homes.push(home);
  for (const path of paths) mkdirSync(join(home, path), { recursive: true });
  return home;
};

test("a repository under a work owner's directory opens in ~/work/home", () => {
  const work = holding(`${HOME}/work/acme`, `${HOME}/work/home`);

  expect(directoryFor("acme/app", HOME, work)).toBe(`${HOME}/work/home`);
});

test("dotfiles opens in ~/dotfiles, and any other repository in ~/personal/<name>", () => {
  const all = holding(`${HOME}/dotfiles`, `${HOME}/personal/forge-view`);

  expect(directoryFor("vieitesss/dotfiles", HOME, all)).toBe(`${HOME}/dotfiles`);
  expect(directoryFor("vieitesss/forge-view", HOME, all)).toBe(`${HOME}/personal/forge-view`);
});

test("a directory that is not there offers no Implementation", () => {
  // The work owner's directory exists, but not the home the manager would open in.
  expect(directoryFor("acme/app", HOME, holding(`${HOME}/work/acme`))).toBeNull();
  expect(directoryFor("acme/app", HOME, holding())).toBeNull();
});

test("the session label is the directory's name, prefixed by its parent's when that is not home", () => {
  expect(sessionLabel(`${HOME}/work/home`, HOME)).toBe("work_home");
  expect(sessionLabel(`${HOME}/dotfiles`, HOME)).toBe("dotfiles");
  expect(sessionLabel(`${HOME}/personal/forge-view`, HOME)).toBe("personal_forge-view");
});

test("a dot in a directory's name is an underscore in the label", () => {
  expect(sessionLabel(`${HOME}/personal/forge.view`, HOME)).toBe("personal_forge_view");
});

test("a home written with a trailing slash labels a directory under it the same", () => {
  expect(sessionLabel(`${HOME}/dotfiles`, `${HOME}/`)).toBe("dotfiles");
});

test("a window is named the way the Item's page names it", () => {
  expect(windowLabel("acme/app", 7)).toBe("acme/app#7");
});

test("the directory rule read off a real home finds the work directory and labels it", () => {
  const home = homeWith("work/acme", "work/home");

  expect(implementationFor("acme/app", home)).toEqual({ label: "work_home", directory: `${home}/work/home` });
});

test("a home with no directory for the repository offers no Implementation", () => {
  expect(implementationFor("acme/app", homeWith())).toBeNull();
});

const URL = "https://github.com/acme/app/issues/7";

/** The Item every rex test opens: one issue of a repository under a work owner. */
const ISSUE = { repo: "acme/app", number: 7, url: URL };

/** Where that issue's Implementation opens, as the directory rule states it. */
const place = (home: string) => ({ label: "work_home", directory: `${home}/work/home` });

test("an Implementation joins the session already labelled for its directory", async () => {
  const home = homeWith("work/acme", "work/home");
  const rex = fakeRex({
    "session.list": { sessions: [{ session_id: "session:1", label: "work_home" }, { session_id: "session:2", label: "dotfiles" }] },
    "session.view": { windows: [] },
    "session.new_window": { window_id: "window:1", block_ids: ["block:1"] },
  });

  await openImplementation(place(home), ISSUE, rex.runner);

  expect(methods(rex.calls)).toEqual(["session.list", "session.view", "session.new_window"]);
  expect(rex.calls[1]).toEqual(["api", "call", "session.view", JSON.stringify({ session_id: "session:1" })]);
});

test("a directory with no session yet gets one, labelled for it and rooted in it", async () => {
  const home = homeWith("work/acme", "work/home");
  const rex = fakeRex({
    "session.list": { sessions: [{ session_id: "session:9", label: "dotfiles" }] },
    "session.create": { session_id: "session:1", initial_windows: [] },
    "session.view": { windows: [] },
    "session.new_window": { window_id: "window:1", block_ids: ["block:1"] },
  });

  await openImplementation(place(home), ISSUE, rex.runner);

  expect(methods(rex.calls)).toEqual(["session.list", "session.create", "session.view", "session.new_window"]);
  expect(payload(rex.calls[1])).toEqual({
    label: "work_home",
    initial_windows: [
      { layout: { block: { flavor: "com.superlogical.terminal.shell", options: { cwd: `${home}/work/home` } } } },
    ],
  });
});

test("the new window runs the manager, in the directory, at the issue's URL", async () => {
  const home = homeWith("work/acme", "work/home");
  const rex = fakeRex({
    "session.list": { sessions: [{ session_id: "session:1", label: "work_home" }] },
    "session.view": { windows: [] },
    "session.new_window": { window_id: "window:1", block_ids: ["block:1"] },
  });

  await openImplementation(place(home), ISSUE, rex.runner);

  expect(payload(rex.calls[2])).toEqual({
    session_id: "session:1",
    window_label: "acme/app#7",
    layout: {
      block: {
        flavor: "com.superlogical.terminal.shell",
        options: {
          cwd: `${home}/work/home`,
          command: ["claude", "--model", "claude-opus-5-5", "--effort", "medium", `/manager Implement ${URL}`],
        },
      },
    },
  });
});

test("an Item whose window is already open is focused, and starts no second manager", async () => {
  const home = homeWith("work/acme", "work/home");
  // No answer for session.new_window: a second window would fail this test outright.
  const rex = fakeRex({
    "session.list": { sessions: [{ session_id: "session:1", label: "work_home" }] },
    "session.view": {
      windows: [
        { window_id: "window:8", label: "acme/app#8" },
        { window_id: "window:7", label: "acme/app#7" },
      ],
    },
    "session.focus_window": { revision: 3 },
  });

  await openImplementation(place(home), ISSUE, rex.runner);

  expect(methods(rex.calls)).toEqual(["session.list", "session.view", "session.focus_window"]);
  expect(payload(rex.calls[2])).toEqual({ session_id: "session:1", window_id: "window:7" });
});

/**
 * A rex that keeps the sessions and windows it is given and holds its first call until the test lets
 * it go, so two opens made at once meet inside one call the way two clicks on the same Item do.
 */
const heldRex = () => {
  const sessions: { session_id: string; label: string }[] = [];
  const windows: { window_id: string; label: string }[] = [];
  let entered!: () => void;
  const firstCall = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let go!: () => void;
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  const runner: RexRunner = async (args) => {
    const body = JSON.parse(args[3] ?? "null") as { label?: string; window_label?: string };
    const answer = (value: unknown) => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });
    entered();
    await held;
    switch (args[2]) {
      case "session.list":
        return answer({ sessions: [...sessions] });
      case "session.create": {
        const session = { session_id: `session:${sessions.length + 1}`, label: body.label ?? "" };
        sessions.push(session);
        return answer(session);
      }
      case "session.view":
        return answer({ windows: [...windows] });
      case "session.new_window": {
        const window = { window_id: `window:${windows.length + 1}`, label: body.window_label ?? "" };
        windows.push(window);
        return answer(window);
      }
      default:
        return answer({});
    }
  };
  return { runner, sessions, windows, firstCall, release: () => go() };
};

test("two Implementations asked for at once open one session and one window", async () => {
  const home = homeWith("work/acme", "work/home");
  const rex = heldRex();

  // The first open is in flight, inside its first rex call, when the second one starts: two clicks
  // on the same Item, with nothing but the two promises ordering them.
  const first = openImplementation(place(home), ISSUE, rex.runner);
  await rex.firstCall;
  const second = openImplementation(place(home), ISSUE, rex.runner);
  rex.release();
  await Promise.all([first, second]);

  expect(rex.sessions).toHaveLength(1);
  expect(rex.windows).toHaveLength(1);
});

test("a refused rex call reports what rex said", async () => {
  const home = homeWith("work/acme", "work/home");
  const runner: RexRunner = async () => ({ ok: false, stdout: "", stderr: "session_not_found\n" });

  await expect(openImplementation(place(home), ISSUE, runner)).rejects.toThrow("session_not_found");
});
