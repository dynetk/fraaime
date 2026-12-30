import type { BuildingModel } from "./model";

export type RoofFeature = NonNullable<BuildingModel["roofFeatures"]>[number];

export function roofFeatureItems(model: BuildingModel) {
  let drain = 0,
    overhang = 0;
  return (model.roofFeatures ?? []).map((feature, i) => {
    const { kind, inches, location, solid } = feature;
    const dimension = inches
      ? " · " +
        (inches >= 12 ? Math.floor(inches / 12) + "′ " : "") +
        (inches % 12) +
        "″"
      : "";
    const label =
      kind === "chimney"
        ? "Chimney"
        : kind === "parapet"
          ? solid?.type === "parapet"
            ? (solid.ring ? "Courtyard parapet " : "Parapet ") +
              (solid.edge + 1)
            : "Parapet" + dimension
          : kind === "overhang"
            ? "Overhang " + ++overhang + dimension
            : location
              ? "Roof drain " + ++drain
              : "Roof drain callout";
    return { ...feature, index: i, label, id: "roof-feature:" + i };
  });
}

type Roof = BuildingModel["roofs"][number];
type Solid = NonNullable<RoofFeature["solid"]>;
type Chimney = Extract<Solid, { type: "chimney" }>;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1];
const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1]];
const unit = (v: number[]) =>
  v.map((t) => t / Math.max(0.001, Math.hypot(...v)));

export function chimneyOutline(c: number[], s: Chimney) {
  const a = Math.cos(s.angle),
    b = Math.sin(s.angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([i, j]) => [
    c[0] + (i * s.width * a - j * s.depth * b) / 2,
    c[1] + (i * s.width * b + j * s.depth * a) / 2,
  ]);
}

// Clip preview member centerlines to the oriented chimney envelope in plan.
export function crossesChimney(
  center: number[],
  s: Chimney,
  start: number[],
  end: number[],
) {
  let low = 0,
    high = 1;
  const a = Math.cos(s.angle),
    b = Math.sin(s.angle);
  const p = sub([start[0], start[2]], center),
    d = [end[0] - start[0], end[2] - start[2]];
  for (const [u, v, size] of [
    [a, b, s.width],
    [-b, a, s.depth],
  ]) {
    const x = dot(p, [u, v]),
      dx = dot(d, [u, v]);
    if (Math.abs(dx) < 1e-6) {
      if (Math.abs(x) > size / 2) return false;
      continue;
    }
    const t = (-size / 2 - x) / dx,
      r = (size / 2 - x) / dx;
    low = Math.max(low, Math.min(t, r));
    high = Math.min(high, Math.max(t, r));
  }
  return low < high;
}

// Offset towards the roof, reversing the inward direction at courtyard boundaries.
// Intersect adjacent offsets to miter corners, even when thicknesses differ.
export function parapetOutlines(
  roof: Roof,
  s: Extract<Solid, { type: "parapet" }>,
  features: RoofFeature[],
  exclusions: number[][][],
) {
  const ring = (s.ring ? roof.voids?.[s.ring - 1] : roof.vertices)?.map(
    ([x, , z]) => [x, z],
  );
  if (!ring || s.edge >= ring.length) return [];
  const n = ring.length,
    at = (i: number) => ring[(i + n) % n],
    i = s.edge;
  const area = ring.reduce(
    (sum, [x, z], j) => sum + x * at(j + 1)[1] - z * at(j + 1)[0],
    0,
  );
  const sign = Math.sign(area) * (s.ring ? -1 : 1);
  const a = at(i),
    b = at(i + 1),
    dir = unit(sub(b, a)),
    normal = [-dir[1] * sign, dir[0] * sign];
  const length = Math.hypot(...sub(b, a)),
    w = s.thickness;
  const corner = (j: number) => {
    const adjacent = features.find(
      (f) =>
        !f.hidden &&
        f.location?.roofId === roof.id &&
        f.solid?.type === "parapet" &&
        f.solid.ring === s.ring &&
        f.solid.edge === (j + n) % n,
    )?.solid;
    if (adjacent?.type !== "parapet") return 0;
    const u = unit(sub(at(j + 1), at(j))),
      cross = [-u[1] * sign, u[0] * sign];
    const den = dot(dir, cross);
    if (Math.abs(den) < 0.25) return 0;
    const offset = (adjacent.thickness - w * dot(normal, cross)) / den;
    return Math.sign(offset) * Math.min(Math.abs(offset), length * 0.48);
  };
  let spans = [[0, length]];
  // Do not build across a nearby skylight or its perimeter frame.
  for (const hole of exclusions) {
    const pts = hole.map((p) => sub(p, a));
    const depths = pts.map((p) => dot(p, normal));
    if (Math.min(...depths) >= w || Math.max(...depths) <= 0) continue;
    const along = pts.map((p) => dot(p, dir));
    const lo = Math.min(...along),
      hi = Math.max(...along);
    spans = spans.flatMap(([l, h]) =>
      [
        [l, Math.min(lo, h)],
        [Math.max(hi, l), h],
      ].filter(([x, y]) => y - x > 1),
    );
  }
  const point = (t: number, d: number) =>
    a.map((v, j) => v + dir[j] * t + normal[j] * d);
  return spans.map(([l, h]) => [
    point(l, 0),
    point(h, 0),
    point(h + (h === length ? Math.max(corner(i + 1), -(h - l) * 0.48) : 0), w),
    point(l + (l === 0 ? Math.min(corner(i - 1), (h - l) * 0.48) : 0), w),
  ]);
}
