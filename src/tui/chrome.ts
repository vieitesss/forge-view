// The chrome every screen draws in: the top bar with its breadcrumb and the corner's age, the rule
// under the body, the footer, the box `y` raises, and the help box `?` opens. Every screen shares
// these, so they live here rather than in each one.

import { drawBox, text, truncate, widthOf, type Frame, type Rect } from "tui";

import type { PollerStatus } from "../poller/index.ts";
import { palette } from "./palette.ts";
import type { HelpEntry } from "./screen.ts";

/** How long the popup that `y` raises stays on screen. */
export const COPIED_MS = 2000;

/** The warning's suffix: the sentence is the footer until the first key, and this says so. */
const WARNING_DISMISSES = " · any key dismisses";

/** What the footer puts between its keys. Every screen joins its own entries with it too. */
const SEPARATOR = " · ";

/** The top bar: where the owner is, as `Home › owner/name › #314`, and how old the data is. */
export function drawTopBar(frame: Frame, bar: Rect, trail: readonly string[], corner: string | null): void {
  const { styles, theme } = frame;
  text(frame, bar.x, bar.y, trail.join(" › "), styles.style({ bold: true }), bar);
  if (!corner) return;
  text(frame, Math.max(bar.x, bar.x + bar.columns - widthOf(corner)), bar.y, corner, styles.style(theme.muted), bar);
}

/** The rule between the body and the footer, edge to edge. */
export function drawRule(frame: Frame, rule: Rect): void {
  text(frame, rule.x, rule.y, "─".repeat(Math.max(0, rule.columns)), frame.styles.style(frame.theme.muted), rule);
}

/** The footer: the warning a second front end earned until the first key, and the keys after. */
export function drawFooter(frame: Frame, foot: Rect, hints: string, warning: string | null): void {
  const { styles, theme } = frame;
  const words = warning ? `${warning}${WARNING_DISMISSES}` : hints;
  const tone = warning ? styles.style({ fg: palette().tone.wait }) : styles.style(theme.muted);
  text(frame, foot.x, foot.y, truncate(words, foot.columns), tone, foot);
}

/** The keys every footer carries, in the keymap's words: the *Everywhere* keys whose meaning is the
 * same on every screen. A screen's own keys come before them, and `exit` is the way out — `q quit`
 * on Home, `q back` everywhere else. */
export function commonHints(exit: "q back" | "q quit"): string {
  return `o y link · R reload · / search · ? help · ${exit}`;
}

/** The footer's words: the screen's own keys while they fit, then the keys the app keeps on every
 * screen. A screen's entry gives way whole, first to last, and the tail gives way from its front,
 * so nothing is ever cut mid-word: the help and the way out of the screen survive every width. */
export function footerHints(own: string, tail: string, columns: number): string {
  const keptTail: string[] = [];
  let tailWidth = 0;
  const tailParts = tail.split(SEPARATOR);
  for (let i = tailParts.length - 1; i >= 0; i--) {
    const part = tailParts[i]!;
    const size = widthOf(part) + (keptTail.length === 0 ? 0 : widthOf(SEPARATOR));
    if (tailWidth + size > columns) break;
    keptTail.unshift(part);
    tailWidth += size;
  }
  const room = columns - tailWidth - (keptTail.length === 0 ? 0 : widthOf(SEPARATOR));
  const kept: string[] = [];
  let used = 0;
  for (const part of own === "" ? [] : own.split(SEPARATOR)) {
    const size = widthOf(part) + (kept.length === 0 ? 0 : widthOf(SEPARATOR));
    if (used + size > room) break;
    kept.push(part);
    used += size;
  }
  return [...kept, ...keptTail].join(SEPARATOR);
}

/** A box over what is already drawn: its border, and nothing of what was under it inside. */
export function overlay(frame: Frame, box: Rect, options: Parameters<typeof drawBox>[2]): Rect {
  const inner = drawBox(frame.cells, box, options);
  for (let y = inner.y; y < inner.y + inner.rows; y++) text(frame, inner.x, y, " ".repeat(inner.columns), 0, inner);
  return inner;
}

/** The popup `y` raises: a small box at the bottom right of the screen's body. */
export function drawCopied(frame: Frame, body: Rect, url: string): void {
  const { styles, theme } = frame;
  const columns = Math.min(widthOf(`Copied ${url}`) + 4, body.columns);
  if (columns < 6 || body.rows < 3) return;
  const box: Rect = { x: body.x + body.columns - columns, y: body.y + body.rows - 3, columns, rows: 3 };
  const inner = overlay(frame, box, { style: styles.style(theme.border) });
  text(frame, inner.x + 1, inner.y, truncate(`Copied ${url}`, inner.columns - 2), styles.style({ fg: palette().tone.ok }), inner);
}

/** The keys as a box over the screen: `?` opens it, `?` or `escape` closes it. The box takes the
 * width its entries need — a column for the longest shortcut, two columns apart, and the longest
 * meaning after it — so a meaning ends in `…` only when the screen is narrower than that. */
export function drawHelp(frame: Frame, entries: readonly HelpEntry[]): void {
  const { rect, styles, theme } = frame;
  const keys = Math.max(...entries.map(([shortcut]) => widthOf(shortcut)), 0) + 2;
  const meanings = Math.max(...entries.map(([, meaning]) => widthOf(meaning)), 0);
  const columns = Math.min(keys + meanings + 2, rect.columns);
  const rows = Math.min(entries.length + 2, rect.rows);
  const box: Rect = {
    x: rect.x + Math.max(0, Math.floor((rect.columns - columns) / 2)),
    y: rect.y + Math.max(0, Math.floor((rect.rows - rows) / 2)),
    columns,
    rows,
  };
  const inner = overlay(frame, box, {
    style: styles.style(theme.border),
    title: " keys ",
    titleStyle: styles.style(theme.primary),
  });
  entries.slice(0, inner.rows).forEach(([shortcut, meaning], i) => {
    text(frame, inner.x, inner.y + i, truncate(shortcut, keys - 1).padEnd(keys), styles.style({ bold: true }), inner);
    text(frame, inner.x + keys, inner.y + i, truncate(meaning, Math.max(0, inner.columns - keys)), styles.style(theme.muted), inner);
  });
}

/**
 * The corner's words about the data on screen: why it is being fetched, or how old it is. The rate
 * limit comes first because it is the reason nothing newer will arrive for a while.
 */
export function cornerText(status: PollerStatus, oldest: Date | null, reloading: boolean, now: number): string {
  if (status.backedOffUntil) {
    const at = status.backedOffUntil;
    return `GitHub rate limit: resumes ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
  if (reloading) return "reloading…";
  if (oldest === null) return "loading…";
  return `updated ${ageText(now - oldest.getTime())}`;
}

/** Milliseconds as the corner says them: seconds up close, so a reload shows as it lands. */
export function ageText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
