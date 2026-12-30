import { concreteSlabLevels, isSlabFraming } from "./concrete-slab";
import type { BuildingModel } from "./model";
import { roofOpenings } from "./roof-openings";
import { polygonSpans, roofHeight, type FrameLine } from "./framing";
import {
  insideRing,
  openWebTruss,
  trussPositions,
  TRUSS_DEPTH,
  TRUSS_WIDTH,
  WALL_FACE_TOLERANCE,
  withoutTrussCoverage,
  type Member,
} from "./trusses";

type Level = BuildingModel["levels"][number];
type Roof = BuildingModel["roofs"][number];
type Component = BuildingModel["components"][number];

export function roofAssemblyDepth(model: BuildingModel, roof: Roof) {
  const measured = bearingDepth(model, roof);
  // A reconstructed feature requires a membrane datum verified independently
  // of wall tops (which can include the parapet). Keep the default preview
  // below that surface when no bearing depth or explicit truss layout exists.
  if (
    !measured &&
    roof.surface !== "roof-deck" &&
    !model.trussZones?.some(
      (z) =>
        z.confirmed && z.levelId === roof.levelId && z.kind !== "slab-on-grade",
    ) &&
    !model.components.some(
      (c) => c.kind === "truss" && c.levelId === roof.levelId,
    ) &&
    model.roofFeatures?.some((f) => f.solid && f.location?.roofId === roof.id)
  )
    return TRUSS_DEPTH;
  return measured;
}

// Traced vertices can describe the finished surface instead of the wall top.
// Infer a vertical depth only when the exterior profiles agree across the
// plane. A single eave line cannot establish the slope of the underside.
function bearingDepth(model: BuildingModel, roof: Roof) {
  if (roof.surface === "roof-deck" || (!roof.surface && !roof.evidence.length))
    return 0;
  const level = model.levels.find((l) => l.id === roof.levelId);
  if (!level) return 0;
  const plan = ([x, , z]: number[]) => [x, z];
  const outline = roof.vertices.map(plan);
  const holes = (roof.voids ?? []).map((h) => h.map(plan));
  const height = (x: number, z: number) => roofHeight(roof.vertices, x, z);
  if (
    roof.vertices.some(
      ([x, y, z]) => Math.abs(y - height(x, z)) > WALL_FACE_TOLERANCE,
    )
  )
    return 0;

  let min = Infinity,
    max = -Infinity;
  let a: number[] | undefined, b: number[] | undefined;
  let spansPlane = false;
  for (const wall of model.walls) {
    if (wall.levelId !== level.id || wall.role === "interior") continue;
    const profile = wall.topProfile ?? [
      [0, wall.height],
      [1, wall.height],
    ];
    for (const [t, top] of profile) {
      const x = wall.start[0] + t * (wall.end[0] - wall.start[0]);
      const z = wall.start[1] + t * (wall.end[1] - wall.start[1]);
      const p = [x, z];
      if (!insideRing(p, outline) || holes.some((h) => insideRing(p, h)))
        continue;
      const gap = height(x, z) - level.elevation - top;
      min = Math.min(min, gap);
      max = Math.max(max, gap);
      if (max - min > WALL_FACE_TOLERANCE) return 0;
      if (!a) a = p;
      else if (!b) {
        if (Math.hypot(x - a[0], z - a[1]) > WALL_FACE_TOLERANCE) b = p;
      } else {
        const dx = b[0] - a[0],
          dz = b[1] - a[1];
        if (
          Math.abs(dx * (z - a[1]) - dz * (x - a[0])) >
          WALL_FACE_TOLERANCE * Math.hypot(dx, dz)
        )
          spansPlane = true;
      }
    }
  }
  const depth = (min + max) / 2;
  return spansPlane &&
    depth >= 100 &&
    depth <= TRUSS_DEPTH + WALL_FACE_TOLERANCE
    ? Math.min(depth, TRUSS_DEPTH)
    : 0;
}

export function isUpperFloor(model: BuildingModel, level: Level) {
  return model.levels.some((other) => other.elevation < level.elevation);
}

// The inspector moves the parent component. Keep its members local to its center.
export function manualTruss(c: Component) {
  return openWebTruss(
    c.id,
    c.length,
    (u, h) => [u, h - c.height / 2, 0],
    c.height,
  );
}

// A centerline scan misses holes that touch only the side of a truss.
// Project the portion of every hole edge within the member's width onto
// the span. Together with the centerline cuts this covers even concave
// holes and very narrow openings between the center and the outer face.
function roofSpans(rings: number[][][], stations: number[]) {
  const holes = rings.slice(1);
  const result: FrameLine[] = [];
  for (const x of stations) {
    const cuts: number[][] = [];
    const left = x - TRUSS_WIDTH / 2,
      right = x + TRUSS_WIDTH / 2;
    for (const hole of holes)
      for (let i = 0; i < hole.length; i++) {
        let a = hole[i],
          b = hole[(i + 1) % hole.length];
        if (a[0] > b[0]) [a, b] = [b, a];
        if (b[0] <= left + 1e-6 || a[0] >= right - 1e-6) continue;
        const at = (v: number) =>
          a[1] + ((b[1] - a[1]) * (v - a[0])) / (b[0] - a[0]);
        const start = a[0] < left ? at(left) : a[1],
          end = b[0] > right ? at(right) : b[1];
        if (start !== end)
          cuts.push([Math.min(start, end), Math.max(start, end)]);
      }
    cuts.sort((a, b) => a[0] - b[0]);
    for (const { start, end } of polygonSpans(rings, [x])) {
      let cursor = start[1];
      for (const [a, b] of cuts) {
        if (a >= end[1]) break;
        if (a > cursor) result.push({ start: [x, cursor], end: [x, a] });
        cursor = Math.max(cursor, b);
      }
      if (cursor < end[1]) result.push({ start: [x, cursor], end });
    }
  }
  return result;
}

// Surface layouts are illustrative. They never create confirmed room zones.
export function surfaceTrusses(
  model: BuildingModel,
  surface: Level | Roof,
  spacing: number,
  roofDepth = "vertices" in surface ? roofAssemblyDepth(model, surface) : 0,
): Member[] {
  const roof = "vertices" in surface;
  if (roof ? surface.surface === "roof-deck" : !isUpperFloor(model, surface))
    return [];
  const plan = (p: number[]) => [p[0], roof ? p[2] : p[1]];
  const outline = (roof ? surface.vertices : surface.outline).map(plan);
  if (outline.length < 3) return [];
  const holes = roof
    ? roofOpenings(model, surface).map((o) => o.frame ?? o.ring)
    : (surface.voids ?? [])
        .filter((h) => h.length >= 3)
        .map((h) => h.map(plan));
  const extent = (axis: number) => {
    const values = outline.map((p) => p[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  const width = extent(0),
    depth = extent(1);
  if (Math.max(width, depth) > 100000)
    throw Error(
      "Divide floor or roof spans over 100 m before previewing trusses.",
    );
  const elevation = (x: number, z: number) =>
    roof ? roofHeight(surface.vertices, x, z) - roofDepth : surface.elevation;
  // Follow the dominant fall on pitched planes and the shorter axis on flat ones.
  const [x, z] = outline[0];
  const dx = Math.abs(elevation(x + 1, z) - elevation(x, z));
  const dz = Math.abs(elevation(x, z + 1) - elevation(x, z));
  const alongX = Math.abs(dx - dz) > 1e-6 ? dx > dz : width < depth;
  const axes = ([a, b]: number[]) => (alongX ? [b, a] : [a, b]);
  const rings = [outline, ...holes].map((r) => r.map(axes));
  const across = alongX ? depth : width;
  const center = Math.min(...rings[0].map((p) => p[0])) + across / 2;
  const stations = trussPositions(across, spacing).map((v) => center + v);
  const world = (p: number[]) => {
    const [x, z] = axes(p);
    return [x, elevation(x, z), z];
  };
  const spans = (roof && holes.length ? roofSpans : polygonSpans)(
    rings,
    stations,
  ).map((l) => ({
    start: world(l.start),
    end: world(l.end),
  }));
  const clipped = withoutTrussCoverage(
    model,
    spans,
    roof ? undefined : surface.id,
  );
  const members: Member[] = [];
  // Floor trusses hang below the floor datum. Roof trusses sit on the wall top.
  const below = roof
    ? undefined
    : model.levels
        .filter((l) => l.elevation < surface.elevation)
        .sort((a, b) => b.elevation - a.elevation)[0];
  const gap =
    !roof && below ? surface.elevation - (below.elevation + below.height) : 0;
  // Fit a modeled interstory space without changing either story's datum.
  const trussDepth =
    roofDepth || (gap >= 100 ? Math.min(gap, TRUSS_DEPTH) : TRUSS_DEPTH);
  const offset = roof ? 0 : -trussDepth;
  const slab = concreteSlabLevels(model);
  const manual = model.components.filter(
    (c) => c.kind === "truss" && !isSlabFraming(c, slab),
  );
  const bases = new Map(
    model.levels.map((level) => [level.id, level.elevation]),
  );
  for (const [i, { start, end }] of clipped.entries()) {
    const span = Math.hypot(end[0] - start[0], end[2] - start[2]);
    if (span < 100) continue;
    const point = (u: number, h: number): Member["start"] => {
      const t = u / span + 0.5;
      return [
        start[0] + (end[0] - start[0]) * t,
        start[1] + (end[1] - start[1]) * t + offset + h,
        start[2] + (end[2] - start[2]) * t,
      ];
    };
    // A manually placed equivalent takes precedence over its preview station.
    const mid = point(0, 0);
    if (
      manual.some((c) => {
        const base = bases.get(c.levelId);
        return (
          base !== undefined &&
          Math.abs(end[1] - start[1]) < 1 &&
          Math.abs(base + c.elevation - mid[1]) < 1 &&
          Math.abs(c.length - span) < 1 &&
          Math.hypot(c.center[0] - mid[0], c.center[1] - mid[2]) <
            TRUSS_WIDTH &&
          Math.abs(
            Math.sin(((c.rotation - (alongX ? 0 : 90)) * Math.PI) / 180),
          ) < 1e-6
        );
      })
    )
      continue;
    members.push(
      ...openWebTruss(surface.id + ":preview:" + i, span, point, trussDepth),
    );
    if (members.length > 50000)
      throw Error("Divide this surface into smaller truss layouts.");
  }
  return members;
}
