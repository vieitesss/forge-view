// The Agent Panel, from the page: the server renders every word of a Thread, so a run moving is
// read back from its routes and swapped in place, never a reload of the page the owner is on
// (docs/adr/0004-agent-panel-updates-in-place.md). One follow watches what the panel shows as
// busy — the Thread's own state and Activity, and each Agent Session's turn and Activity — and one
// mount step starts it after a load, after a streamed Item and after a swap. The ✕ dismisses a
// finished run and its record. The fold, the conversation's scroll and the composer's box are the page's own state,
// which the server's markup cannot carry, so they are read and painted here. The fold is this
// module's whole: the chord's pure function, the keydown and the title line's button all fold the
// panel, and the composer beside it is client/thread.ts's.

import { paintTokens } from "./tokens.ts";

/** The panel's own key: ⌘⇧K — Ctrl+Shift+K off macOS, the way ⌘K answers Ctrl+K. */
const CHORD = "⌘⇧K";

/** Where the fold is remembered, one entry per Item. */
const KEY = "forge-thread";

/** Where the conversation's scroll is remembered for this tab, one entry per Item. */
const SCROLL = "forge-thread-scroll";

/** A run takes minutes, so a beat a second is enough; the fold or a reload ends it either way. */
const EVERY_MS = 1000;

/** The composer's textarea stops growing here: past it, the text scrolls inside the box. */
const MAX_ROWS = 8;

const pageOf = (): HTMLElement | null => document.getElementById("item-page");

/** The panel on the page, or null when this screen has none. */
const panelOf = (): HTMLElement | null => document.getElementById("agent-panel");

/** The Item the panel is about, as its data attributes name it, or null when they name none. */
const itemKey = (panel: HTMLElement): string | null => panel.dataset["thread"] ?? null;

/** The panel's key on this page: the Item it is about, and where its fold is remembered. */
function keyOf(panel: HTMLElement): string | null {
  const key = itemKey(panel);
  return key ? `${KEY}:${key}` : null;
}

/** The fold the owner chose for this Item last, or null when they never chose one. */
function remembered(key: string): boolean | null {
  try {
    const saved = localStorage.getItem(key);
    return saved === null ? null : saved === "folded";
  } catch {
    return null; // a page with storage closed keeps the server's fold
  }
}

/**
 * The fold: the title line's button while folded, the panel's header while open. Both copies read
 * this one attribute and never a box, so the button is the same control in the same place.
 */
function paint(panel: HTMLElement, folded: boolean): void {
  const host = pageOf();
  if (!host) return;
  host.toggleAttribute("data-thread-folded", folded);
  for (const button of host.querySelectorAll<HTMLButtonElement>("[data-thread-toggle]")) {
    const words = folded ? "Open" : "Collapse";
    button.setAttribute("aria-expanded", folded ? "false" : "true");
    button.setAttribute("aria-label", `${words} the Thread`);
    button.title = `${words} the Thread (${CHORD})`;
  }
  const key = keyOf(panel);
  if (!key) return;
  try {
    // An Item with no message yet always starts folded, so its first open is the server's.
    if (panel.dataset["threadStart"] === "open") localStorage.setItem(key, folded ? "folded" : "open");
  } catch {
    // storage closed: the fold lasts this page
  }
}

const isFolded = (): boolean => pageOf()?.hasAttribute("data-thread-folded") ?? false;

/**
 * The fold when nothing explicit and nothing remembered sets it: the panel's own `data-thread-start`,
 * which the server renders from the Thread, so an Item with nothing to open onto starts folded — a
 * cold Item's panel streams into a skeleton that carries no fold of its own — then the page's
 * attribute, for a page the server drew folded.
 */
const startsFolded = (panel: HTMLElement): boolean => panel.dataset["threadStart"] === "folded" || isFolded();

/** Folds or opens the panel. Opening grows the box to its text and puts the caret in it. */
function fold(panel: HTMLElement, folded: boolean): void {
  paint(panel, folded);
  if (!folded) {
    const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
    if (input) grow(input);
    placeBody(panel);
    input?.focus();
    return;
  }
  // Nothing inside a folded panel may keep the caret: the page takes it back, as the skip link
  // does. `preventScroll` keeps the place a Diff was scrolled to.
  document.getElementById("main")?.focus({ preventScroll: true });
}

export interface FoldKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`: ⌘ is held. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS, and the browser's own Ctrl chord. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut and not the panel's. */
  altKey: boolean;
  /** `event.shiftKey`. */
  shiftKey: boolean;
  /** The key belongs to an IME composition (`event.isComposing`, or `keyCode` 229). */
  composing: boolean;
  /** The key is a hold's auto-repeat, not a fresh press. */
  repeat: boolean;
  /** The focused element takes text: `\` types there, so only the chord folds the panel. */
  typing: boolean;
  /** The focused element is the panel's own composer, the field Escape may leave. */
  composer: boolean;
  /** That composer holds no text: Escape there is the panel's, and with text it belongs to the text. */
  empty: boolean;
  /** The panel is open now, so a key that folds it has something to fold. */
  open: boolean;
}

/** Whether this keydown folds the panel. The chord fires in a text field too: it types nothing. */
export function isFoldKey({ key, metaKey, ctrlKey, altKey, shiftKey, composing, repeat, typing, composer, empty, open }: FoldKeyContext): boolean {
  if (composing || repeat) return false;
  if (!altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === "k") return true;
  // Escape leaves an open panel from its own composer, once the owner has finished writing: it is
  // the key every one of the browser's own boxes answers, so a composer holding text keeps it.
  if (key === "Escape") return open && composer && empty;
  return !metaKey && !ctrlKey && !altKey && !typing && key === "\\";
}

/**
 * The Activity folds the owner opened, by the keys the server gave them. The panel's markup carries
 * no fold, so a swap reads this one before it replaces the panel and puts them back after.
 */
const openActivity = (panel: HTMLElement): string[] =>
  [...panel.querySelectorAll<HTMLDetailsElement>("details[data-activity-key]")]
    .filter((one) => one.open)
    .map((one) => one.dataset["activityKey"] ?? "");

/** Reopens the Activity folds the owner had open, and only the ones the swapped-in panel still holds. */
const reopenActivity = (panel: HTMLElement, keys: readonly string[]): void => {
  const open = new Set(keys);
  if (open.size === 0) return;
  for (const one of panel.querySelectorAll<HTMLDetailsElement>("details[data-activity-key]")) {
    if (open.has(one.dataset["activityKey"] ?? "")) one.open = true;
  }
};

/**
 * The conversation's scroll across a load: a poll reads the page again when the Thread moves, and a
 * freshly rendered `.thread-body` starts at its top. A conversation shows its newest turn, so a
 * load lands at the end — unless the owner was up the history, whose place this tab keeps because
 * reading is what they were doing.
 */
function placeBody(panel: HTMLElement): void {
  const body = panel.querySelector<HTMLElement>(".thread-body");
  const key = itemKey(panel);
  if (!body) return;
  let saved: string | null = null;
  try {
    saved = key ? sessionStorage.getItem(`${SCROLL}:${key}`) : null;
  } catch {
    // storage closed: the newest turn is the convention anyway
  }
  body.scrollTop = saved === null ? body.scrollHeight : Number(saved);
}

/** Keeps the reader's place for the next load, and forgets it once they are back at the newest turn. */
function watchBody(panel: HTMLElement): void {
  const body = panel.querySelector<HTMLElement>(".thread-body");
  const key = itemKey(panel);
  if (!body || !key) return;
  const where = `${SCROLL}:${key}`;
  body.addEventListener(
    "scroll",
    () => {
      try {
        // At the end there is nothing to keep: the newest turn is where the next load lands anyway.
        if (body.scrollHeight - body.scrollTop - body.clientHeight > 1) sessionStorage.setItem(where, String(body.scrollTop));
        else sessionStorage.removeItem(where);
      } catch {
        // storage closed: a load lands at the newest turn
      }
    },
    { passive: true },
  );
}

/** The conversation's scroll from one page to the next: where it opens, and what it remembers. */
function settleBody(panel: HTMLElement): void {
  placeBody(panel);
  watchBody(panel);
}

/** Where the textarea's own height stops and becomes its inner scroll. */
function cap(input: HTMLTextAreaElement): number {
  const style = getComputedStyle(input);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
  const box = input.offsetHeight - input.clientHeight;
  return line * MAX_ROWS + box;
}

/** The prompt box grows with its text, one line at a time, up to its cap. */
export function grow(input: HTMLTextAreaElement): void {
  // A box that measures nothing — the panel folded, so `display: none` — keeps its one-line CSS
  // height: it has no line to grow to until the panel opens and grows it again.
  if (input.scrollHeight === 0) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, cap(input))}px`;
}

/**
 * Whether the run owns the turn, so a send waits for it to end: the panel says where the Thread is,
 * and the owner's typing is never what waits.
 */
export function turnOwned(input: HTMLTextAreaElement): boolean {
  const state = input.closest<HTMLElement>(".agent-panel")?.dataset["threadState"];
  return state === "running" || state === "waiting";
}

/** The send button is off while there is nothing to send, a POST is out, or the run owns the turn. */
export function syncSend(input: HTMLTextAreaElement): void {
  const send = input.parentElement?.querySelector<HTMLButtonElement>("[data-thread-send]") ?? null;
  if (send) send.disabled = input.value.trim() === "" || input.readOnly || turnOwned(input);
}

/** The Agent Panel and the Agent button as the server renders them now, or null when it cannot say.
 * The token palette comes with them: a reply may draw a colour pair the page has not drawn yet. */
async function partsOf(path: string): Promise<{ button: string; panel: string; tokens?: string } | null> {
  const response = await fetch(path).catch(() => null);
  if (!response?.ok) return null;
  return (await response.json().catch(() => null)) as { button: string; panel: string; tokens?: string } | null;
}

/** What the owner was doing in the composer, which the server's panel knows nothing about. */
interface Kept {
  text: string;
  start: number | null;
  end: number | null;
  focused: boolean;
}

/**
 * Reads the Agent Panel and the Agent button again and swaps them onto the page: the server stays
 * the only renderer of a Thread, and the rest of the Item page does not change. The composer's text,
 * its caret, its focus and the fold the page has are the owner's, so they survive the swap. A read
 * that failed changes nothing: the caller's next poll asks again.
 */
export async function refreshAgentPanel(): Promise<boolean> {
  const panel = panelOf();
  const path = panel?.dataset["threadSwap"];
  if (!panel || !path) return false;
  const answer = await partsOf(path);
  if (!answer) return false;
  if (answer.tokens !== undefined) paintTokens(answer.tokens);
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  const kept: Kept | null = input
    ? {
        text: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
        focused: document.activeElement === input,
      }
    : null;
  const folded = isFolded();
  const open = openActivity(panel);
  // The browser parses the server's markup: the panel is the element it renders.
  const box = document.createElement("div");
  box.innerHTML = answer.panel;
  const fresh = box.firstElementChild as HTMLElement | null;
  if (!fresh) return false;
  panel.replaceWith(fresh);
  reopenActivity(fresh, open);
  const agents = document.querySelector<HTMLElement>(".item-agents");
  if (agents) agents.innerHTML = answer.button;
  mountAgentPanel(folded);
  const composer = fresh.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (composer && kept) {
    composer.value = kept.text;
    grow(composer);
    syncSend(composer);
    if (kept.focused) {
      composer.focus();
      composer.setSelectionRange(kept.start, kept.end);
    }
  }
  return true;
}

/**
 * What the routes answer: where the Thread stands against where a run does, and the Activity either
 * has done — the Thread's entries, and a run's count — so a beat that only added a call is news.
 */
type Answer = {
  state?: string;
  status?: string;
  activity?: number | readonly unknown[];
};

/** How much Activity an answer names, or null when it says nothing about it. */
const activityOf = (answer: Answer): number | null => {
  const activity = answer.activity;
  if (Array.isArray(activity)) return activity.length;
  return typeof activity === "number" ? activity : null;
};

/**
 * Whether a count is news against the one the page last took from that route. The markup carries no
 * count, so a route with none remembered — a follow's first beat, or one whose swap was refused —
 * is news: reading the panel again shows every call the server already has.
 */
const grew = (last: number | undefined, count: number | null): boolean =>
  count !== null && (last === undefined || last !== count);

/**
 * One route's answer, or null when the server could not give it: a failed read is not news, so the
 * follow asks again next tick.
 */
async function read(path: string): Promise<Answer | null> {
  try {
    const response = await fetch(path);
    return response.ok ? ((await response.json()) as Answer) : null;
  } catch {
    return null;
  }
}

/** The route a run sits behind, or null when its turn's dataset names none. */
function pathOf(node: HTMLElement): string | null {
  const path = node.dataset["agentSession"];
  return path ? path : null;
}

/** What the panel on the page shows as busy: a Thread that is moving, and each run going. */
interface Busy {
  /** The Thread's route and the state the panel shows it in, when the panel shows it moving. */
  thread: { path: string; state: string } | null;
  /** The route of each Agent Session whose turn shows it running. */
  runs: string[];
}

/** Reads what the page says is busy: the Thread's state, and every turn that shows a run going. */
function busyOf(): Busy {
  const panel = panelOf();
  const path = panel?.dataset["threadPoll"];
  const state = panel?.dataset["threadState"];
  const moving = state === "running" || state === "waiting";
  const runs = [...document.querySelectorAll<HTMLElement>(".thread-run.running[data-agent-session]")].flatMap(
    (turn) => pathOf(turn) ?? [],
  );
  return { thread: path && state && moving ? { path, state } : null, runs };
}

/**
 * One beat's reads: whether any route says the busy panel has moved — a run that ended, a Thread
 * that left its state, or Activity the page has not taken yet — and what each route answered.
 */
interface Beat {
  moved: boolean;
  /** How much Activity each route answered, for the caller to remember once a swap lands with it. */
  counts: Map<string, number>;
}

/** Reads the busy routes and says whether the panel has moved, with the counts a swap would take. */
async function moved(busy: Busy, counts: Map<string, number>): Promise<Beat> {
  const answered = new Map<string, number>();
  const added = (path: string, answer: Answer): boolean => {
    const count = activityOf(answer);
    if (count !== null) answered.set(path, count);
    return grew(counts.get(path), count);
  };
  const moves: boolean[] = [];
  for (const path of busy.runs) {
    const answer = await read(path);
    if (answer === null) continue;
    // The count is read even when the status already moved, so the swap lands on the right one.
    moves.push(answer.status !== "running" || added(path, answer));
  }
  if (busy.thread) {
    const answer = await read(busy.thread.path);
    if (answer !== null) moves.push(answer.state !== busy.thread.state || added(busy.thread.path, answer));
  }
  return { moved: moves.includes(true), counts: answered };
}

/** The one follow this page runs: a swap, a send and a mount leave one poll, not one each. */
let following = false;

/**
 * Follows whatever the panel shows as busy until it shows nothing: each run's route and the
 * Thread's are read every beat, and any answer that differs from the page — another state, another
 * status, or an Activity count the page has not taken yet — reads the panel again and swaps it in.
 * A read the server could not answer, and a swap it refused, are not news: the page stays as it is
 * and the next beat asks again, because a route's count is remembered only once a swap lands with
 * it. One follow runs at a time, so the poll a swap, a send and a mount each ask for is the one
 * already going.
 */
export async function follow(): Promise<void> {
  if (following) return;
  following = true;
  /** How much Activity each route answered when the panel last took a swap from it. */
  const counts = new Map<string, number>();
  for (;;) {
    const busy = busyOf();
    if (busy.thread === null && busy.runs.length === 0) break;
    const beat = await moved(busy, counts);
    // A swap can put a panel that is busy again on the page: the next beat reads that one. Only a
    // swap that landed takes its counts, so one it refused asks again on the next beat.
    if (beat.moved && (await refreshAgentPanel())) for (const [path, count] of beat.counts) counts.set(path, count);
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
  following = false;
}

/**
 * Mounts the panel the page holds: paints the fold — the owner's on a load, and the one a swap
 * passed on — settles the conversation, grows and syncs the composer, and follows what the panel
 * shows as busy. A load, a streamed Item and a swap all mount, so nothing else starts a poll.
 */
export function mountAgentPanel(folded?: boolean): void {
  const panel = panelOf();
  if (!panel) return;
  const key = keyOf(panel);
  const mine = panel.dataset["threadStart"] === "open" && key ? remembered(key) : null;
  paint(panel, folded ?? mine ?? startsFolded(panel));
  settleBody(panel);
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (input) {
    grow(input);
    syncSend(input);
  }
  void follow();
}

/**
 * The Agent buttons' dots after a dismissal: a run's dot says what the runs below it are doing, so
 * once the last one of its tone is gone its words go too. A Thread's own dot is the Thread's state,
 * never a run's, so it keeps its place.
 */
function repaintDots(): void {
  for (const tone of ["running", "failed"]) {
    if (document.querySelector(`.thread-run.${tone}`)) continue;
    for (const dot of document.querySelectorAll<HTMLElement>(`.thread-dot[aria-label="Agent Session ${tone}"]`)) dot.remove();
  }
}

/** The question the ✕ puts before it deletes: both things it takes are the owner's to lose. */
const DISMISS = "Dismiss this run? Its record and resume command will be deleted.";

/**
 * ✕: a finished run's turn goes, and so does its record — once the owner has said so. A run still
 * going stays where it is.
 */
async function drop(button: HTMLButtonElement): Promise<void> {
  const turn = button.closest<HTMLElement>("[data-agent-session]");
  const path = turn ? pathOf(turn) : null;
  if (!turn || !path) return;
  if (!confirm(DISMISS)) return;
  const response = await fetch(path, { method: "DELETE" }).catch(() => null);
  if (!response?.ok) return;
  turn.remove();
  repaintDots();
}

/**
 * Stop: the run ends where it stands, and the panel is read again to show what the server now says.
 * A route that refuses — nothing was running any more — is no reason to keep a page that is behind.
 */
async function halt(button: HTMLButtonElement): Promise<void> {
  const path = button.dataset["threadStop"] ?? button.dataset["agentStop"];
  if (!path) return;
  await fetch(path, { method: "POST" }).catch(() => null);
  await refreshAgentPanel();
}

/** Whether the focused element takes text, where `\` is a character and not a shortcut. */
function typing(): boolean {
  // `activeElement` is an element or nothing; a textarea is only one of the elements that types.
  const active = document.activeElement as HTMLElement | null;
  return active !== null && (active.isContentEditable || active.matches("input, textarea, select"));
}

/** The panel's own composer, when the caret is in it: the one field Escape may leave the panel from. */
function composerOf(panel: HTMLElement): HTMLTextAreaElement | null {
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  return input !== null && document.activeElement === input ? input : null;
}

export function installAgentPanel(): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const dismiss = target?.closest<HTMLButtonElement>("[data-agent-dismiss]");
    if (dismiss) void drop(dismiss);
    const stop = target?.closest<HTMLButtonElement>("[data-thread-stop], [data-agent-stop]");
    if (stop) void halt(stop);
    const toggle = target?.closest<HTMLButtonElement>("[data-thread-toggle]");
    if (toggle) {
      const panel = panelOf();
      if (panel) fold(panel, !isFolded());
    }
  });
  document.addEventListener("keydown", (event) => {
    const panel = panelOf();
    if (!panel) return;
    const composer = composerOf(panel);
    const folded = isFolded();
    if (
      isFoldKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        composing: event.isComposing || event.keyCode === 229,
        repeat: event.repeat,
        typing: typing(),
        composer: composer !== null,
        empty: composer?.value === "",
        open: !folded,
      })
    ) {
      event.preventDefault(); // the page claims the key before the browser or the field where it can
      fold(panel, !folded);
    }
  });
  // The script runs before the page body is parsed: the rendered panel is mounted once it is.
  document.addEventListener("DOMContentLoaded", () => mountAgentPanel());
}
