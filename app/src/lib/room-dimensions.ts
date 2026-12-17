import type { BuildingModel } from "./model";
import {
  zoneLocal,
  zonePoint,
  zoneFitsFloor,
  zonesOverlap,
  type Zone,
} from "./trusses";

type Issue = BuildingModel["issues"][number];
// Older compilers only retained feet rounded to two decimals. Require the
// entire rounding interval to pass, and never parse free-form source notes.
export function printedDimension(i: Issue) {
  if (!i.elementId || !/^rooms-.+-\d+$/.test(i.id) || i.severity !== "warning")
    return;
  const match =
    /: traced (width|depth) (\d+\.\d{2}) ft differs from printed clear \1 (\d+\.\d{2}) ft\. Correct walls\/room against the source before confirmation\.$/.exec(
      i.message,
    );
  if (!match) return;
  const axis = match[1] as "width" | "depth";
  return {
    axis,
    target: i.printedMm ?? Number(match[3]) * 304.8,
    tolerance: i.printedMm === undefined ? 25.4 - 1.524 : 25.4,
    original: match[2],
  };
}

export function roomFits(model: BuildingModel, only?: Set<string>) {
  const proposals = new Map<string, Zone>();
  const rooms = model.trussZones ?? [];
  const byId = new Map(rooms.map((z) => [z.id, z]));
  for (const i of model.issues) {
    if (!i.elementId || (only && !only.has(i.elementId)) || i.resolved)
      continue;
    const dim = printedDimension(i),
      z = byId.get(i.elementId);
    if (
      !dim ||
      !z ||
      z.confirmed ||
      !z.inferred ||
      z.members ||
      z.heightReview ||
      z.kind !== "ceiling" ||
      !z.evidence.length ||
      z.spanAxis
    )
      continue;
    if (
      (z[dim.axis] / 304.8).toFixed(2) !== dim.original ||
      Math.abs(z[dim.axis] - dim.target) <= 25.4
    )
      continue;
    const level = model.levels.find((l) => l.id === z.levelId);
    if (!level) continue;
    const axis = dim.axis === "width" ? 0 : 1,
      other = 1 - axis;
    const half = z[dim.axis] / 2,
      reach = (axis === 0 ? z.depth : z.width) / 2;
    const faces: number[][] = [[], []];
    for (const w of model.walls) {
      if (w.levelId !== z.levelId) continue;
      const a = zoneLocal(z, w.start),
        b = zoneLocal(z, w.end);
      if (
        Math.max(a[other], b[other]) <= -reach ||
        Math.min(a[other], b[other]) >= reach
      )
        continue;
      if (Math.abs(a[axis] - b[axis]) > 1) {
        // Ignore perpendicular boundaries, reject diagonal or crossing walls
        // through the proposed clear interior.
        if (
          Math.abs(a[other] - b[other]) > 1 &&
          Math.min(a[axis], b[axis]) < half &&
          Math.max(a[axis], b[axis]) > -half &&
          Math.max(a[other], b[other]) > -reach + 100 &&
          Math.min(a[other], b[other]) < reach - 100
        )
          faces[0].push(NaN);
        if (
          Math.abs(a[other] - b[other]) <= 1 &&
          Math.abs(a[other]) < reach - 100 &&
          Math.min(a[axis], b[axis]) < half &&
          Math.max(a[axis], b[axis]) > -half
        )
          faces[0].push(NaN);
        continue;
      }
      const c = (a[axis] + b[axis]) / 2,
        face = c - (Math.sign(c) * w.thickness) / 2;
      if (Math.abs(face) > half + 100) continue;
      // A partial return, divider or second wall near either side is ambiguous.
      faces[c < 0 ? 0 : 1].push(
        Math.min(a[other], b[other]) <= -reach &&
          Math.max(a[other], b[other]) >= reach
          ? face
          : NaN,
      );
    }
    if (faces.some((side) => side.length !== 1 || !Number.isFinite(side[0])))
      continue;
    const [lo, hi] = faces.map((side) => side[0]);
    if (
      Math.max(Math.abs(lo + half), Math.abs(hi - half)) > 100 ||
      hi - lo < 100 ||
      hi - lo > 100000 ||
      Math.abs(hi - lo - dim.target) > dim.tolerance
    )
      continue;
    const shift = (lo + hi) / 2;
    const candidate: Zone = {
      ...z,
      [dim.axis]: hi - lo,
      center: axis === 0 ? zonePoint(z, shift, 0) : zonePoint(z, 0, shift),
    };
    if (candidate.center.some((v) => Math.abs(v) > 1e7)) continue;
    // Never use a fit on one axis to validate a conflicting second dimension.
    if (
      model.issues.some(
        (j) =>
          j !== i && j.elementId === z.id && !j.resolved && printedDimension(j),
      )
    )
      continue;
    if (
      !zoneFitsFloor(candidate, level) ||
      rooms.some(
        (other) =>
          other.id !== z.id &&
          other.levelId === z.levelId &&
          (zonesOverlap(candidate, other) ||
            zonesOverlap(candidate, proposals.get(other.id) ?? other)),
      )
    )
      continue;
    proposals.set(z.id, candidate);
  }
  return proposals;
}

export function applyRoomFits(
  model: BuildingModel,
  only?: Set<string>,
): BuildingModel {
  const fits = roomFits(model, only);
  if (!fits.size) return model;
  return {
    ...model,
    trussZones: model.trussZones?.map((z) => fits.get(z.id) ?? z),
  };
}
