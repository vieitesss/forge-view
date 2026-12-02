// Pure geometry for the Relation Graph's edges.

export interface Point {
  x: number;
  y: number;
}

/**
 * Where an edge from `from` to `to` ends so that its arrowhead tip sits exactly on the edge of
 * the target node: on the line, `radius` short of the node's centre. Coincident points give `to`.
 */
export function arrowTip(from: Point, to: Point, radius: number): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { x: to.x, y: to.y };
  return { x: to.x - (dx / length) * radius, y: to.y - (dy / length) * radius };
}
