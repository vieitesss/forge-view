// docs/tui-keymap.md read as the keys it names, section by section, for the tests that hold the doc
// and the TUI to each other: src/tui/keymap-doc.test.ts holds it to what `?` draws, and
// src/tui/key-help-parity.test.ts holds each screen's footer and `?` to what its keys do. Shared, so
// both read a heading and its Key column the same way.

import { readFileSync } from "node:fs";

const DOC = new URL("../../docs/tui-keymap.md", import.meta.url);

/** The keys one shortcut or one doc Key column names: `enter l`, `ctrl-a`/`ctrl-e` and
 * `` `enter`, `l` `` all break into the keys they stand for. A cell that is only a separator names
 * that separator as its key, so the `/` and `,` keys are not split away to nothing. */
export const keys = (text: string): string[] => {
  const bare = text.replaceAll("`", "").trim();
  if (bare === "/" || bare === ",") return [bare];
  return bare.split(/[/,\s]+/).filter((key) => key !== "");
};

/** One headed section of the doc: its title, the line the heading sits on, every key its Key column
 * names, and the keys it spells in backticks — a key, as the doc writes it, against the prose a cell
 * explains it with (`enter`, `l` on a repository group header). Only the first column counts, so an
 * Action cell's prose adds no key. */
export interface DocSection {
  title: string;
  line: number;
  keys: Set<string>;
  named: Set<string>;
}

/** The keys one Key cell spells in backticks, as the keys they stand for. */
const spelled = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].flatMap((span) => keys(span[1]!));

/** Every headed section of the doc, by title: what `docs/tui-keymap.md` says each one answers. */
export const docSections = (): Map<string, DocSection> => {
  const sections = new Map<string, DocSection>();
  let current: DocSection | null = null;
  readFileSync(DOC, "utf8")
    .split("\n")
    .forEach((text, index) => {
      const heading = /^#{2,4} (.+)$/.exec(text);
      if (heading) {
        current = { title: heading[1]!.trim(), line: index + 1, keys: new Set(), named: new Set() };
        sections.set(current.title, current);
        return;
      }
      const cell = /^\|([^|]*)\|/.exec(text)?.[1]?.trim();
      if (current === null || cell === undefined || cell === "Key" || /^-+$/.test(cell)) return;
      for (const key of keys(cell)) current.keys.add(key);
      for (const key of spelled(cell)) current.named.add(key);
    });
  return sections;
};
