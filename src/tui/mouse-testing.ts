// What the mouse tests of the pages share.

/** What the helpers need of a test page. */
interface MousePage {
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
