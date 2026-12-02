// Pure geometry for the Relation Graph's edges.

export interface Point {
  x: number;
  y: number;
}

/** At a node's boundary a stem is 0.43 x the node's radius across, as the app icon's stems are. */
const FLARE_WIDTH = 0.43;
/** The flare runs 0.36 x the radius out from the boundary, then the stem is straight. */
const FLARE_RUN = 0.36;

/** One decimal is finer than the eye at node size, and keeps the path a short, cheap string. */
const round = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * The filled outline of one edge: a stem `2 * stemHalf` wide from the edge of `from` to the edge
 * of `to`, flaring into both nodes as the app icon's stems do. Its corners sit exactly on each
 * node's boundary and the path closes behind them, so the node's own fill hides the ends.
 * Coincident nodes give an empty path.
 */
export function stemPath(from: Point, to: Point, fromRadius: number, toRadius: number, stemHalf: number): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return "";
  const ux = dx / length;
  const uy = dy / length;
  // Across the stem: where the flare's corners sit, each side of the line.
  const nx = -uy;
  const ny = ux;
  /** A point `from` the origin: `along` down the stem, `across` it. */
  const at = (origin: Point, along: number, across: number): string =>
    `${round(origin.x + ux * along + nx * across)} ${round(origin.y + uy * along + ny * across)}`;
  /** The flare at one end: how far across and along its corners are, and how long it runs. */
  const flare = (radius: number) => {
    const across = radius * FLARE_WIDTH;
    return { across, along: Math.sqrt(radius * radius - across * across), run: radius * FLARE_RUN };
  };
  const start = flare(fromRadius);
  const end = flare(toRadius);
  const startRun = start.along + start.run;
  const endRun = end.along + end.run;
  return [
    `M${at(from, start.along, start.across)}`,
    `Q${at(from, start.along + start.run / 2, stemHalf)} ${at(from, startRun, stemHalf)}`,
    `L${at(to, -endRun, stemHalf)}`,
    `Q${at(to, -end.along - end.run / 2, stemHalf)} ${at(to, -end.along, end.across)}`,
    `L${at(to, -end.along, -end.across)}`,
    `Q${at(to, -end.along - end.run / 2, -stemHalf)} ${at(to, -endRun, -stemHalf)}`,
    `L${at(from, startRun, -stemHalf)}`,
    `Q${at(from, start.along + start.run / 2, -stemHalf)} ${at(from, start.along, -start.across)}`,
    "Z",
  ].join(" ");
}
