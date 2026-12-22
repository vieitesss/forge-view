#!/usr/bin/env bun
// PROTOTYPE, throwaway: which layout should the Repository view take? (GitHub issue #82, slice 1)
//
//   bun prototype/repo-view/main.ts [D|A|B|C]      `v` switches the layout, `q` on Home or ctrl-c quits
//
// Four layouts over the same fake repository: D laid out as the Item page is, A flat tabs, B Code and
// Items, C Overview. It starts on D, the one the owner asked for after seeing the other three. It draws
// through the app's own src/tui on an in-memory store filled from data.ts: no network, no `gh`, no
// file read or written outside this checkout. Not production code: delete it once the owner picked.

import { runApp, text, truncate, widthOf, type Frame, type Key } from "tui";

import { systemClock } from "../../src/clock.ts";
import { openStore, type Store } from "../../src/store/index.ts";
import { createNoticeSlot, screenStack, type ScreenStack } from "../../src/tui/app.ts";
import { noticeOf } from "../../src/tui/chrome.ts";
import { homeScreen } from "../../src/tui/home.ts";
import { itemScreen, type ItemDeps } from "../../src/tui/item-view.ts";
import { followBackground, followScheme, schemeNotices } from "../../src/tui/palette.ts";
import type { RepoDeps } from "../../src/tui/repo-view.ts";
import type { Screen } from "../../src/tui/screen.ts";
import { COMMITS, DETAILS, detailOf, ITEMS, REPO } from "./data.ts";
import { layoutD } from "./layout-d.ts";
import { layoutA, layoutB, layoutC } from "./layouts.ts";

const LAYOUTS = [
  { key: "D", name: "Page and tabs", build: layoutD },
  { key: "A", name: "Flat tabs", build: layoutA },
  { key: "B", name: "Code and Items", build: layoutB },
  { key: "C", name: "Overview", build: layoutC },
] as const;

const memory = openStore(":memory:", systemClock);
memory.track(REPO);
await memory.putRepo(REPO, ITEMS);
for (const detail of DETAILS) memory.putItem(REPO, detail.item.number, detail);
for (const commit of COMMITS.slice(0, 3)) memory.putCommitFiles(REPO, commit.oid, { files: [...detailOf(commit).files], parent: null });
memory.pin(REPO, 207);

let redraw = (): void => {};
let quit = (): void => {};

/** One layout's whole app: Home under it, and everything it opens on top. Each keeps its own place. */
function appOf(build: (deps: RepoDeps) => Screen, index: number): ScreenStack {
  const notices = createNoticeSlot();
  const say = (words: string): void => notices.emit(noticeOf(systemClock, words));
  // Untracking would leave nothing to look at, so the prototype only says it.
  const store: Store = { ...memory, untrack: () => (say(`Prototype: ${REPO} stays tracked`), false) };
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async () => {
      await Bun.sleep(600);
      await memory.putRepo(REPO, ITEMS);
    },
    refreshMissing: () => {},
    refreshItem: async () => true,
    localStatus: () => [],
  };
  const common = { store, poller, clock: systemClock, open: (url: string) => say(`Prototype: would open ${url}`), redraw: () => redraw(), emitNotice: notices.emit };
  const refused = async (): Promise<never> => {
    throw new Error("the prototype asks GitHub for nothing");
  };
  const itemDeps: ItemDeps = { ...common, githubTransport: refused, updateBranch: refused };
  const item = (repo: string, number: number): Screen => itemScreen(itemDeps, repo, number);
  const layout = build({ ...common, repo: REPO, item });
  const home = homeScreen({ ...common, item, localBranch: () => null });
  // The real Home, whose repository header opens this layout instead of today's Repository view.
  const start: Screen = {
    ...home,
    key(input, frame) {
      if (input === OPEN) return { kind: "push", screen: layout };
      const answer = home.key(input, frame);
      return typeof answer === "object" && "kind" in answer && answer.kind === "push" && answer.screen.encode().stack["s"] === "repo" ? { kind: "push", screen: layout } : answer;
    },
  };
  const stack = screenStack(start, { quit: () => quit(), clock: systemClock, redraw: () => redraw(), notices, mouse: (on) => void (wantsMouse[index] = on) });
  stack.key(OPEN, undefined as unknown as Frame);
  return stack;
}
/** Which layout asks for the mouse: D does, for its divider, as the Item page does. */
const wantsMouse: boolean[] = [];
let reporting = false;
const reportMouse = (on: boolean): void => {
  if (on === reporting || !process.stdout.isTTY) return;
  reporting = on;
  process.stdout.write(on ? "\x1b[?1002h\x1b[?1006h" : "\x1b[?1006l\x1b[?1002l");
};
const OPEN: Key = { name: "enter", text: "", base: "enter", event: "press", ctrl: false, alt: false, shift: false, alone: true };

const apps = LAYOUTS.map((layout, index) => appOf(layout.build, index));
let at = Math.max(0, LAYOUTS.findIndex((layout) => layout.key === process.argv[2]?.toUpperCase()));

/** The switcher, on the rule over the footer: no layout draws there, and it is no part of the design. */
function drawSwitcher(frame: Frame): void {
  const { rect, styles } = frame;
  const y = rect.y + rect.rows - 2;
  const parts = [
    { words: " PROTO ", on: false },
    ...LAYOUTS.map((layout, index) => ({ words: ` ${layout.key} ${layout.name} `, on: index === at })),
    { words: " v next ", on: false },
  ];
  const width = parts.reduce((sum, part) => sum + widthOf(part.words), 0);
  let x = rect.x + Math.max(0, Math.floor((rect.columns - width) / 2));
  for (const part of parts) {
    text(frame, x, y, truncate(part.words, Math.max(0, rect.x + rect.columns - x)), styles.style(part.on ? { bg: "#f5c400", fg: "#1f2328", bold: true } : { fg: "#f5c400", bg: "#1f2328" }), rect);
    x += widthOf(part.words);
  }
}

const app = runApp({
  view(frame) {
    redraw = frame.redraw;
    apps[at]!.view(frame);
    drawSwitcher(frame);
    reportMouse(wantsMouse[at] === true);
  },
  keys(input, frame) {
    if (input.name === "reply") {
      followBackground(input.text);
      return true;
    }
    if (input.ctrl && input.text === "z") return false;
    if (!input.ctrl && !input.alt && input.text === "v") {
      at = (at + 1) % LAYOUTS.length;
      return true;
    }
    return apps[at]!.key(input, frame);
  },
});
quit = () => app.stop();

// The terminal's colours, asked and followed as the app does (src/tui/app.ts, `runTui`).
const onChunk = (chunk: Uint8Array | string): void => {
  const scheme = schemeNotices(String(chunk)).schemes.at(-1);
  if (scheme === undefined) return;
  followScheme(scheme);
  process.stdout.write("\x1b]11;?\x1b\\");
  redraw();
};
if (process.stdout.isTTY) {
  process.stdout.write("\x1b[?2031h\x1b[?996n\x1b]11;?\x1b\\");
  process.stdin.on("data", onChunk);
}
// Ages, popups and notices leave on a tick, as in the app.
const tick = setInterval(() => redraw(), 1000);
const code = await app.done();
reportMouse(false);
clearInterval(tick);
if (process.stdout.isTTY) process.stdout.write("\x1b[?2031l");
for (const each of apps) each.stop();
memory.close();
process.exit(code);
