function segmentDistance(p: number[], a: number[], b: number[]) {
  const dx = b[0] - a[0],
    dz = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(
      1,
      ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1),
    ),
  );
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
}
export function edgeDistance(p: number[], polygon: number[][]) {
  let distance = Infinity;
  for (let i = 0; i < polygon.length; i++)
    distance = Math.min(
      distance,
      segmentDistance(p, polygon[i], polygon[(i + 1) % polygon.length]),
    );
  return distance;
}
