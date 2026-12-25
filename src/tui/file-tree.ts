// The file tree shared by the Diff and the Repository view's files: nested nodes built from leaves
// that carry a path, the rows their folds leave, what a key does to the cursor and folds, and the
// rows drawn as they are. The caller supplies the leaf's own payload and what stands beside a name.

import { truncate, widthOf } from "tui";

import { cutText, tailOf } from "./cells.ts";

/** Where a name's extension starts: the first dot of its last segment, so `.test.ts` is one
 * extension and a dot in a folder above the name is not this name's business. `-1` when it has
 * none. */
function extensionAt(name: string): number {
  const segment = name.lastIndexOf("/") + 1;
  const dot = name.indexOf(".", segment);
  return dot > segment ? dot : -1;
}

/**
 * `name` cut to `columns` cells in the middle: its start, an ellipsis, its tail and, while there is
 * room for it, its extension. A tree that cut the tail alone drew two files of one folder alike
 * (`uid-…` twice), where the words that tell them apart sit past the start. The extension is paid
 * for before the room is split, and only while the name's own words keep three columns either side
 * of the mark: in a narrow tree `.test.ts` would fill the whole tail and say nothing the next file's
 * row does not say too, so the tail comes from the stem alone there (`uid…tems`, `uid…-ctl`). Both
 * ends come from one text at two places that never meet, so a stem too short to hold both gives way
 * to the whole name (`file…name`) rather than to its own start drawn twice (`file…file`).
 */
export function truncateMiddle(name: string, columns: number): string {
  if (widthOf(name) <= columns) return name;
  // No room for a start, a mark and a tail: cut the tail, as any label too long for its pane goes.
  if (columns < 3) return truncate(name, columns);
  const room = columns - 1;
  const dot = extensionAt(name);
  const own = dot > 0 ? name.slice(dot) : "";
  const whole = own !== "" && widthOf(own) + 6 <= room;
  // Without the room for it, the tail is taken from the stem: `.test.ts` on its own says nothing the
  // next file's row does not say too, and the word in front of it is what tells them apart.
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const rest = room - (whole ? widthOf(own) : 0);
  // The head and the tail are cut from one text at two places that never meet, so no character of the
  // name is drawn twice. A stem no wider than the room cannot hold both: the whole name is cut
  // instead (`file…name`), where cutting the stem alone drew its start at both ends (`file…file`).
  const source = widthOf(stem) > rest ? stem : name;
  const head = Math.floor(rest / 2);
  return `${cutText(source, 0, head).text}…${tailOf(source, rest - head)}${whole ? own : ""}`;
}

/**
 * A folder's chain cut to `columns`: the deepest folder is the one that names the rows under it, so
 * it stays whole and the folders between it and the first are what goes (`e2e/…/github`), rather
 * than a cut that lands inside a segment (`e2e/_…s__/github`).
 */
export function shortenChain(label: string, columns: number): string {
  if (widthOf(label) <= columns) return label;
  const parts = label.split("/");
  const elided = `${parts[0]}/…/${parts.at(-1)}`;
  return parts.length > 2 && widthOf(elided) <= columns ? elided : truncateMiddle(label, columns);
}
