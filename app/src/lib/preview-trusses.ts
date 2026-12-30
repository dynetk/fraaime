import { concreteSlabLevels, isSlabFraming } from "./concrete-slab";
import type { BuildingModel } from "./model";
import { polygonSpans, roofHeight } from "./framing";
import {
  openWebTruss,
  trussPositions,
  TRUSS_DEPTH,
  TRUSS_WIDTH,
  withoutTrussCoverage,
  type Member,
} from "./trusses";

type Level = BuildingModel["levels"][number];
type Roof = BuildingModel["roofs"][number];
type Component = BuildingModel["components"][number];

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

// Surface layouts are illustrative. They never create confirmed room zones.
export function surfaceTrusses(
  model: BuildingModel,
  surface: Level | Roof,
  spacing: number,
): Member[] {
  const roof = "vertices" in surface;
  if (roof ? surface.surface === "roof-deck" : !isUpperFloor(model, surface))
    return [];
  const plan = (p: number[]) => [p[0], roof ? p[2] : p[1]];
  const outline = (roof ? surface.vertices : surface.outline).map(plan);
  if (outline.length < 3) return [];
  const holes = (surface.voids ?? [])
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
    roof ? roofHeight(surface.vertices, x, z) : surface.elevation;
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
  const spans = polygonSpans(rings, stations).map((l) => ({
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
  const trussDepth = gap >= 100 ? Math.min(gap, TRUSS_DEPTH) : TRUSS_DEPTH;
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
