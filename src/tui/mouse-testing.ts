// The left button on a test app, as the terminal reports it, and what a Selection bands on the frame.

import { palette } from "./palette.ts";

/** What the helpers need of a test page. */
interface MousePage {
  app: { input: (bytes: string) => void; cell: (x: number, y: number) => { bg?: unknown } };
  screen: () => string[];
}

export interface At {
  x: number;
  y: number;
}

/** Where `words` first stands on the drawn frame. */
export const spot = (page: MousePage, words: string): At => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(words));
  if (y < 0) throw new Error(`not drawn: ${words}`);
  return { x: lines[y]!.indexOf(words), y };
};

const report = (page: MousePage, code: number, { x, y }: At, end: "M" | "m"): void => {
  page.app.input(`\x1b[<${code};${x + 1};${y + 1}${end}`);
  page.screen();
};

/** The left button going down on `at`, or moving to it while down. */
export const move = (page: MousePage, what: "press" | "drag", at: At): void => report(page, what === "press" ? 0 : 32, at, "M");

/** The left button let go on `at`. */
export const release = (page: MousePage, at: At): void => report(page, 0, at, "m");

/** A press on the first of `through`, a drag over the rest, and the release on the last. */
export const drag = (page: MousePage, ...through: (string | At)[]): void => {
  const cells = through.map((each) => (typeof each === "string" ? spot(page, each) : each));
  move(page, "press", cells[0]!);
  for (const cell of cells.slice(1)) move(page, "drag", cell);
  release(page, cells.at(-1)!);
};

/** The code of the rows a Selection bands, top to bottom, short of their numbers, signs and borders. */
export const selected = (page: MousePage): string[] => {
  const { selectBg, selectCursorBg } = palette();
  return page.screen().flatMap((line, y) => {
    const x = Array.from({ length: line.length }, (_, i) => i).find((i) => {
      const { bg } = page.app.cell(i, y);
      return bg === selectBg || bg === selectCursorBg;
    });
    if (x === undefined) return [];
    return [line.slice(x).replace(/[│┃].*$/u, "").replace(/^[\s\d▐+−-]*/u, "").trimEnd()];
  });
};
