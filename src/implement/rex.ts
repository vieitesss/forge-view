// An Implementation: the owner's own manager, opened in a Rex terminal from an Item's page. The
// website only opens it — no output comes back and nothing is recorded — so this module does no
// more than find the directory, the session and the window, and start the manager in it. The rex
// CLI is injected, the way `gh` is, so tests never reach the owner's sessions.

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { parseRepo } from "../repo-id.ts";

/** The block flavor a window here starts: a terminal, running a command when it has one. */
const SHELL = "com.superlogical.terminal.shell";

/** The manager, as the owner chose it: Opus at medium effort, driving `/manager`. */
const MANAGER = ["claude", "--model", "claude-opus-5-5", "--effort", "medium"];

/** What one rex call answered; a refused call carries the CLI's own words. */
export interface RexResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** Runs the rex CLI with these arguments, from the first one after `rex`. The one seam tests fake. */
export type RexRunner = (args: string[]) => Promise<RexResult>;

/** Where one Item's Implementation opens: the session, and the directory the manager starts in. */
export interface Implementation {
  /** The Rex session's label, as `session_label` in `~/dotfiles/rex/sessions.lua` writes it. */
  label: string;
  /** The absolute directory the manager starts in. */
  directory: string;
}

/** Whether a path is a directory the owner can open something in. */
const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

/**
 * The Rex session's label for a directory: its name with `.` as `_`, prefixed by its parent's
 * name when the parent is not the home directory. `~/work/home` is `work_home`; `~/dotfiles` is
 * `dotfiles`, because every directory directly under home is its own label.
 */
export function sessionLabel(directory: string, home: string): string {
  const place = resolve(directory);
  const name = basename(place).replaceAll(".", "_");
  const parent = dirname(place);
  return parent === resolve(home) ? name : `${basename(parent).replaceAll(".", "_")}_${name}`;
}

/**
 * Where a repository's Implementation opens, or null when it has nowhere to open: a repository
 * under a `~/work/<owner>` directory opens in `~/work/home`, `vieitesss/dotfiles` in `~/dotfiles`,
 * and any other in `~/personal/<name>`. A directory that does not exist offers no Implementation.
 */
export function directoryFor(repo: string, home: string, exists: (path: string) => boolean): string | null {
  const parsed = parseRepo(repo);
  if (parsed === null) return null;
  const directory = exists(join(home, "work", parsed.owner))
    ? join(home, "work", "home")
    : parsed.id === "vieitesss/dotfiles"
      ? join(home, "dotfiles")
      : join(home, "personal", parsed.name);
  return exists(directory) ? directory : null;
}

/** One window per Item, named the way the Item's page names it. */
export const windowLabel = (repo: string, number: number): string => `${repo}#${number}`;

/** Where this repository's Implementation opens on this machine; null when its directory is missing. */
export const implementationFor = (repo: string, home = homedir()): Implementation | null => {
  const directory = directoryFor(repo, home, isDirectory);
  return directory === null ? null : { label: sessionLabel(directory, home), directory };
};

/** What `session.list` answers: every session's label, in the order the server keeps them. */
interface SessionList {
  sessions: { session_id: string; label: string }[] | null;
}

/** What `session.view` answers, as far as a window's label goes. */
interface SessionView {
  windows: { window_id: string; label: string }[] | null;
}

/** One rex API call's JSON answer, or the CLI's own words when it refused. */
async function call<T>(runner: RexRunner, method: string, args: object | null): Promise<T> {
  const argv = ["api", "call", method, ...(args === null ? [] : [JSON.stringify(args)])];
  const result = await runner(argv);
  if (!result.ok) throw new Error(result.stderr.trim() || `rex ${method} failed`);
  return JSON.parse(result.stdout) as T;
}

/** The session labelled for this directory, created with a shell in it when there is none yet. */
async function sessionFor(runner: RexRunner, place: Implementation): Promise<string> {
  const listed = await call<SessionList>(runner, "session.list", null);
  const found = (listed.sessions ?? []).find((session) => session.label === place.label);
  if (found) return found.session_id;
  const created = await call<{ session_id: string }>(runner, "session.create", {
    label: place.label,
    initial_windows: [{ layout: { block: { flavor: SHELL, options: { cwd: place.directory } } } }],
  });
  return created.session_id;
}

/**
 * Opens the manager for this Item in Rex, in the session labelled for `place`'s directory: one
 * window per Item. A window already there is focused and starts nothing, so a second click never
 * opens a second manager; any other Item's window is left alone. Two calls for one session run one
 * after the other, so the second finds the window the first opened instead of opening its own.
 */
export async function openImplementation(
  place: Implementation,
  item: { repo: string; number: number; url: string },
  runner: RexRunner,
): Promise<void> {
  await inOrder(place.label, () => open(place, item, runner));
}

/**
 * The open still running for each session label: the next one for that label waits for it, so the
 * find-or-create below sees what the one before it made. The server is one process, so this chain
 * is the whole of the guarantee.
 */
const running = new Map<string, Promise<void>>();

/** Runs `work` after every earlier run for `key`, whichever way those ended. */
async function inOrder(key: string, work: () => Promise<void>): Promise<void> {
  const ahead = running.get(key) ?? Promise.resolve();
  const done = ahead.then(work);
  // The next caller waits on a run that cannot fail; this call alone reports the failure.
  const settled = done.catch(() => {});
  running.set(key, settled);
  void settled.then(() => {
    if (running.get(key) === settled) running.delete(key);
  });
  await done;
}

/** The find-or-create itself: the session's window for this Item, focused or opened. */
async function open(
  place: Implementation,
  item: { repo: string; number: number; url: string },
  runner: RexRunner,
): Promise<void> {
  const sessionId = await sessionFor(runner, place);
  const label = windowLabel(item.repo, item.number);
  const view = await call<SessionView>(runner, "session.view", { session_id: sessionId });
  const existing = (view.windows ?? []).find((window) => window.label === label);
  if (existing) {
    await call(runner, "session.focus_window", { session_id: sessionId, window_id: existing.window_id });
    return;
  }
  await call(runner, "session.new_window", {
    session_id: sessionId,
    window_label: label,
    layout: {
      block: {
        flavor: SHELL,
        options: { cwd: place.directory, command: [...MANAGER, `/manager Implement ${item.url}`] },
      },
    },
  });
}

/**
 * The rex CLI on this machine. A server started from a pane inherits that pane's session, block
 * and client, so those three are dropped: every call here names the session it acts on.
 */
export const rexRunner: RexRunner = async (args) => {
  const env = { ...process.env };
  delete env["REX_SESSION"];
  delete env["REX_BLOCK"];
  delete env["REX_CLIENT"];
  const child = Bun.spawn(["rex", ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { ok: code === 0, stdout, stderr };
};
