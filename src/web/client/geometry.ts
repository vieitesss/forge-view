// Pure geometry for the Relation Graph's edges.

export interface Point {
  x: number;
  y: number;
}

/** One end of a stem: the node it meets, and how wide the stem is there. */
export interface StemEnd {
  /** How far the node's fill reaches from its centre: the stem's corners sit on that boundary. */
  radius: number;
  /** Half the stem's width at this end. Two different halves draw a taper, which shows the way. */
  half: number;
  /** Whether the end flares out to the node's boundary as the app icon's stems do. */
  flared: boolean;
}

/** At a flared end the stem widens to 0.43 x the node's radius, as the app icon's stems do. */
const FLARE_WIDTH = 0.43;
/** The flare runs 0.36 x the radius out from the boundary, then the stem is straight. */
const FLARE_RUN = 0.36;

/** One decimal is finer than the eye at node size, and keeps the path a short, cheap string. */
const round = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * The filled outline of one edge: a stem from the edge of `from` to the edge of `to`, `2 * half`
 * wide at each end, so two different halves draw a taper between them. A flared end widens to the
 * node's boundary as the app icon's stems do; any other meets it square, at the stem's own width.
 * Its corners sit exactly on each node's boundary and the path closes behind them, so the node's
 * own fill hides the ends. Coincident nodes give an empty path.
 */
export function stemPath(from: Point, to: Point, fromEnd: StemEnd, toEnd: StemEnd): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return "";
  const ux = dx / length;
  const uy = dy / length;
  // Across the stem: where the corners sit, each side of the line.
  const nx = -uy;
  const ny = ux;
  /** A point `along` the stem from `origin`, `across` it. */
  const at = (origin: Point, along: number, across: number): string =>
    `${round(origin.x + ux * along + nx * across)} ${round(origin.y + uy * along + ny * across)}`;
  /** An end of the stem, measured from its node's centre: where its corners sit, and its flare. */
  const endOf = (end: StemEnd) => {
    const across = end.flared ? end.radius * FLARE_WIDTH : end.half;
    const run = end.flared ? end.radius * FLARE_RUN : 0;
    return { across, run, along: Math.sqrt(end.radius * end.radius - across * across), half: end.half };
  };
  /**
   * From one corner of an end to the stem's straight run, on one side of the line: a flare curves
   * out to the boundary, and an end that meets it square is already at the stem's width.
   */
  const intoStem = (origin: Point, end: ReturnType<typeof endOf>, dir: number, side: number): string =>
    end.run === 0
      ? ""
      : ` Q${at(origin, dir * (end.along + end.run / 2), side * end.half)} ${at(origin, dir * (end.along + end.run), side * end.half)}`;
  /** From the stem's straight run out to one corner of an end: the other half of a flare. */
  const outOfStem = (origin: Point, end: ReturnType<typeof endOf>, dir: number, side: number): string =>
    end.run === 0
      ? ""
      : ` Q${at(origin, dir * (end.along + end.run / 2), side * end.half)} ${at(origin, dir * end.along, side * end.across)}`;
  const start = endOf(fromEnd);
  const finish = endOf(toEnd);
  return [
    `M${at(from, start.along, start.across)}${intoStem(from, start, 1, 1)}`,
    `L${at(to, -finish.along - finish.run, finish.half)}${outOfStem(to, finish, -1, 1)}`,
    `L${at(to, -finish.along, -finish.across)}${intoStem(to, finish, -1, -1)}`,
    `L${at(from, start.along + start.run, -start.half)}${outOfStem(from, start, 1, -1)}`,
    "Z",
  ].join(" ");
}
