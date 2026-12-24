// The Labels list opened with `t` over the Item page or the Preview on Home and the Repository view:
// every Label of the focused Item in GitHub's order, one chip per line, full name wrapped onto more
// lines instead of cut. Its box takes the keys and scrolls when more labels than fit are listed; no
// row is focused. The window's life — opened on one Item, closed when the keys leave it or the box
// has no room, panes covered — is the one floating windows share.

import { text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { Item, Label } from "../github/index.ts";
import { drawFloatingBox } from "./chrome.ts";
import { gChord, type GChord } from "./chord.ts";
import type { PaneSink } from "./encode.ts";
import { createFloatingWindow, type FloatingWindow } from "./floating-window.ts";
import { CHIP_PADDING, chipStyle } from "./label-row.ts";
import { pageOf } from "./page.ts";
import type { HelpSection } from "./screen.ts";

/** The footer while the Labels list is over the page: it holds the page, so it says the whole footer
 * and the app adds nothing to it. */
const LABELS_KEYS = "Labels: j k scroll · d u page · gg G ends · t esc h q close";

/** The `?` section the Labels list adds while it holds the keys, under the heading the keymap names. */
const LABELS_HELP: readonly HelpSection[] = [
  {
    name: "Labels list",
    entries: [
      ["j k, ↑ ↓", "scroll one line"],
      ["d u", "scroll half a page"],
      ["gg / G", "first / last Label"],
      ["t esc h q", "close the Labels list"],
    ],
  },
];

/** Where the Labels list stands: its first drawn line, how many rows its box showed, and the most it
 * could scroll to, with the half-typed `g` its `gg` chord waits on. */
interface LabelsList {
  top: number;
  rows: number;
  max: number;
  chord: GChord;
}

const createLabelsList = (): LabelsList => ({ top: 0, rows: 0, max: 0, chord: gChord() });

/** Puts the list over the page at its top: says whether the Item had a Label to list. */
function openLabels(tab: LabelsList, item: Item): boolean {
  if (!item.labels.length) return false;
  tab.top = 0;
  tab.rows = 0;
  tab.max = 0;
  tab.chord.forget();
  return true;
}

/** One drawn line of the Labels list: one wrapped part of one Label's name. */
interface LabelLine {
  label: Label;
  part: string;
}

/** The Labels list as a frame lays it out: the Item whose Labels it lists, the box's rect, the pane
 * whose border it blanks, the lines it wraps the names to, and what its border says of them. */
export interface LabelsBox {
  item: Item;
  box: Rect;
  over: Rect;
  lines: readonly LabelLine[];
  label: string;
  count: string;
}

/**
 * The Item's Labels list as its box stands over `pane`, under the header and the tabs: one Label per
 * line in GitHub's order, its full name wrapped when wider than the box, on its own colour. The box
 * is as wide as the widest Label's name or its own title with the count, never wider than the page
 * leaves and never narrower than `LEAST_COLUMNS`. Null with no Label to list, or no room for even a
 * row inside its border.
 */
function labelsBox(inside: Rect, bottom: number, item: Item): LabelsBox | null {
  const labels = item.labels;
  if (!labels.length) return null;
  const label = `Labels of ${item.repo}#${item.number}`;
  const count = `${labels.length} ${labels.length === 1 ? "Label" : "Labels"}`;
  const content = Math.max(
    widthOf(` ${label} `) + widthOf(count) + 4,
    ...labels.map((each) => widthOf(` ${each.name} `)),
  );
  const columns = Math.min(Math.max(content + 2, LEAST_COLUMNS), Math.max(0, inside.columns - 4));
  if (columns < LEAST_COLUMNS) return null;
  const room = columns - 2 - CHIP_PADDING;
  const lines: LabelLine[] = [];
  for (const each of labels) {
    const parts = wrap(each.name, Math.max(1, room));
    if (!parts.length) parts.push("");
    for (const part of parts) lines.push({ label: each, part });
  }
  const rows = Math.min(lines.length + 2, Math.max(0, bottom - inside.y));
  if (rows < 3) return null;
  const box: Rect = { x: inside.x + 2, y: inside.y, columns, rows };
  return { item, box, over: inside, lines, label, count };
}

/** Draws the Labels list `boxed` laid out: the box's border with its title and count, the scroll
 * marks on its bottom border, and the lines it holds. */
function drawLabels(tab: LabelsList, frame: Frame, boxed: LabelsBox, log?: PaneSink): void {
  const { box, over, lines, label, count } = boxed;
  const innerRows = Math.max(0, box.rows - 2);
  tab.rows = innerRows;
  tab.max = Math.max(0, lines.length - innerRows);
  tab.top = Math.max(0, Math.min(tab.max, tab.top));
  const below = Math.max(0, lines.length - innerRows - tab.top);
  // The box takes the keys, so its border is the heavy square one, and the file names it by what its
  // title says it lists.
  log?.open("labels", box, { bd: "s", t: label });
  const inner = drawFloatingBox(frame, box, { title: label, note: count, above: tab.top, below }, over);
  log?.at({ sc: tab.top });
  for (const [offset, line] of lines.slice(tab.top, tab.top + innerRows).entries()) {
    const y = inner.y + offset;
    text(frame, inner.x, y, ` ${line.part} `, chipStyle(frame, line.label), inner);
    log?.line(line.part);
  }
}

/** The keys the Labels list answers. It holds the page until it closes: `t`, `esc`, `h` and `q`
 * close it, and its scroll keys always answer, even when every Label already fits, so no key reaches
 * the page under its box. Only `?` goes to the app, as it does over any box. */
function keyLabels(tab: LabelsList, input: Key, close: () => void): boolean {
  const plain = !input.ctrl && !input.alt;
  if (input.name === "escape" || (plain && (input.text === "h" || input.text === "q" || input.text === "t"))) {
    close();
    return true;
  }
  const scroll = (to: number): true => {
    tab.top = Math.max(0, Math.min(tab.max, to));
    return true;
  };
  const chord = tab.chord.feed(input);
  if (chord === "held") return true;
  if (chord === "gg") return scroll(0);
  if (input.name === "down" || (plain && input.text === "j")) return scroll(tab.top + 1);
  if (input.name === "up" || (plain && input.text === "k")) return scroll(tab.top - 1);
  if (plain && input.text === "d") return scroll(tab.top + pageOf(tab.rows));
  if (plain && input.text === "u") return scroll(tab.top - pageOf(tab.rows));
  if (plain && input.text === "G") return scroll(tab.max);
  return false;
}

/** The Labels list as a screen uses it: the shared floating window, with how many Labels `item` has. */
export interface LabelsOverlay extends FloatingWindow<LabelsBox> {
  /** How many Labels the list draws for `item`, as the Item page's count names it. */
  count(item: Item): number;
}

export function createLabelsOverlay(): LabelsOverlay {
  const tab = createLabelsList();
  const window = createFloatingWindow<LabelsBox>({
    begin: (item) => openLabels(tab, item),
    layout: (inside, bottom, item) => labelsBox(inside, bottom, item),
    draw: (frame, boxed, log) => drawLabels(tab, frame, boxed, log),
    key: (input, _frame, _item, close) => keyLabels(tab, input, close),
    footer: LABELS_KEYS,
    help: LABELS_HELP,
  });
  return { ...window, count: (item) => item.labels.length };
}

/** The narrowest the Labels box draws: under this the page leaves no room for a Label, so it draws
 * none. */
const LEAST_COLUMNS = 24;
