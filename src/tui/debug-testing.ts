// Shared helpers for the tests that write a Debug comment through the app: saving one over the frame
// it describes, finding its panes, and holding every pane inside the term at the two terminal sizes
// the layout tests cover. The test files import these instead of copying the helpers.

import { expect } from "bun:test";

/** A test harness that drives keys through the app and collects the Debug comment files its sink took. */
export interface DebugCommentTui {
  press(shortcut: string): string | Promise<string>;
  type(words: string): string | Promise<string>;
  readonly written: readonly { text: string }[];
}

/** Writes one Debug comment over the frame the app shows now: `ctrl-o`, `enter`, the remark, `enter`. */
export const writeDebugComment = async (tui: DebugCommentTui, words: string): Promise<Record<string, unknown>> => {
  await tui.press("ctrl+o");
  await tui.press("enter");
  await tui.type(words);
  await tui.press("enter");
  const last = tui.written.at(-1)!;
  return JSON.parse(last.text) as Record<string, unknown>;
};

/** The names of the panes a comment writes, in the order it writes them. */
export const panesOf = (comment: Record<string, unknown>): string[] =>
  (comment["panes"] as { p: string }[]).map((pane) => pane.p);

/** One pane of a comment, as the short key names it. */
export const paneOf = (comment: Record<string, unknown>, name: string): Record<string, unknown> => {
  const pane = (comment["panes"] as Record<string, unknown>[]).find((each) => each["p"] === name);
  if (pane === undefined) throw new Error(`the Debug comment has no pane ${name}`);
  return pane;
};

/** Every pane of a comment fits the term, and the term is the one the comment was written at. */
export const expectPanesInside = (comment: Record<string, unknown>, columns: number, rows: number): void => {
  expect(comment["term"]).toEqual([columns, rows]);
  for (const pane of comment["panes"] as { p: string; b: [number, number, number, number] }[]) {
    expect(pane.b[2]).toBeGreaterThan(0);
    expect(pane.b[3]).toBeGreaterThan(0);
    expect(pane.b[0] + pane.b[2]).toBeLessThanOrEqual(columns);
    expect(pane.b[1] + pane.b[3]).toBeLessThanOrEqual(rows);
  }
};

/** The size guard: every pane inside the term, the named panes carrying rows, and the encoded comment
 * shorter than the frame it describes. */
export const expectCommentFits = (
  comment: Record<string, unknown>,
  options: { columns: number; rows: number; frame: string; text: string; rowsIn?: readonly string[] },
): void => {
  const { columns, rows, frame, text, rowsIn = [] } = options;
  expectPanesInside(comment, columns, rows);
  for (const name of rowsIn) {
    expect((paneOf(comment, name)["rows"] as unknown[]).length).toBeGreaterThan(0);
  }
  expect(text.length).toBeLessThan(frame.length);
};
