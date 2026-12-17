import { minimumWallTop, type BuildingModel } from "./model";

type Wall = BuildingModel["walls"][number];
const span = (w: Wall) =>
  Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);
export function fitsOpening(
  model: BuildingModel,
  wall: Wall,
  center: number[],
  width: number,
  height: number,
  sill: number,
  replacementId?: string,
  tolerance = 25,
) {
  const length = span(wall);
  if (!length || width <= 0 || height <= 0) return false;
  const along =
    ((center[0] - wall.start[0]) * (wall.end[0] - wall.start[0]) +
      (center[1] - wall.start[1]) * (wall.end[1] - wall.start[1])) /
    length;
  const perpendicular =
    Math.abs(
      (center[0] - wall.start[0]) * (wall.end[1] - wall.start[1]) -
        (center[1] - wall.start[1]) * (wall.end[0] - wall.start[0]),
    ) / length;
  const offset = along - width / 2;
  if (
    perpendicular > Math.min(150, wall.thickness) ||
    offset < -tolerance ||
    offset + width > length + tolerance ||
    width > length ||
    sill + height >
      minimumWallTop(
        wall,
        Math.max(0, offset),
        Math.min(length, offset + width),
      ) +
        1
  )
    return false;
  const start = Math.max(0, Math.min(offset, length - width));
  return !model.openings.some(
    (o) =>
      o.id !== replacementId &&
      o.wallId === wall.id &&
      sill < o.sill + o.height &&
      sill + height > o.sill &&
      start < o.offset + o.width - 1 &&
      start + width > o.offset + 1,
  );
}

/** No nearest-wall guessing: a repair requires a known orientation, same level,
 * plan evidence, no custom framing, and exactly one collision-free candidate. */
export function alternativeOpeningHost(
  model: BuildingModel,
  original: Wall | undefined,
  center: number[],
  width: number,
  height: number,
  sill: number,
  planPage: number,
  replacementId?: string,
): Wall | undefined {
  if (!original || !original.inferred || !span(original)) return;
  const candidates = model.walls.filter((w) => {
    if (
      w.id === original.id ||
      w.levelId !== original.levelId ||
      !w.inferred ||
      !span(w) ||
      model.framingAssemblies?.some((a) => a.wallId === w.id) ||
      !w.evidence.some((e) => e.page === planPage)
    )
      return false;
    const dot = Math.abs(
      ((w.end[0] - w.start[0]) * (original.end[0] - original.start[0]) +
        (w.end[1] - w.start[1]) * (original.end[1] - original.start[1])) /
        (span(w) * span(original)),
    );
    return (
      dot >= Math.cos((5 * Math.PI) / 180) &&
      fitsOpening(model, w, center, width, height, sill, replacementId)
    );
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Close tiny drafting gaps only; never bridge a doorway or choose between junctions. */
export function snapWallJunction(
  point: number[],
  model: BuildingModel,
  levelId: string,
): number[] {
  const choices = new Map<string, number[]>();
  for (const w of model.walls.filter((w) => w.levelId === levelId)) {
    const length = span(w);
    if (!length) continue;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((point[0] - w.start[0]) * (w.end[0] - w.start[0]) +
          (point[1] - w.start[1]) * (w.end[1] - w.start[1])) /
          length ** 2,
      ),
    );
    const p = [
      w.start[0] + t * (w.end[0] - w.start[0]),
      w.start[1] + t * (w.end[1] - w.start[1]),
    ];
    const distance = Math.hypot(point[0] - p[0], point[1] - p[1]);
    if (distance < 1e-6) return point;
    if (distance <= Math.min(25, w.thickness / 4))
      choices.set(p.map((n) => n.toFixed(1)).join(","), p);
  }
  return choices.size === 1 ? [...choices.values()][0] : point;
}
