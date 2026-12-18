import type { BuildingModel } from "./model";
import {
  zoneLocal,
  zonePoint,
  zoneFitsFloor,
  zonesOverlap,
  type Zone,
} from "./trusses";
import { printedDimension } from "./room-measurements";
export { printedDimension } from "./room-measurements";

// A trace can drift on both axes. Only correct both together when every
// inside face is unique, continuous and agrees with the printed dimensions.
function enclosedFit(
  model: BuildingModel,
  z: Zone,
  recovery = false,
  draft: boolean | "outline" = false,
): Zone | undefined {
  // The draft outline may follow a closed wall loop even when a printed
  // dimension disagrees. The original measurement stays on the returned
  // zone. Confirmation and preview always use the strict one-inch check.
  const tolerance = draft === "outline" ? 203.2 : 25.4;
  const targets = z.printedClearMm;
  if (!recovery && (!targets?.width || !targets.depth)) return;
  const drift = recovery ? 152.4 : 100;
  const edges: { face: number; lo: number; hi: number }[][] = [[], [], [], []];
  const returns: { k: number; face: number; lo: number; hi: number }[] = [];
  const half = [z.width / 2, z.depth / 2];
  for (const w of model.walls) {
    if (w.levelId !== z.levelId) continue;
    const a = zoneLocal(z, w.start),
      b = zoneLocal(z, w.end);
    if (
      half.some(
        (v, k) =>
          Math.min(a[k], b[k]) > v + drift + w.thickness / 2 ||
          Math.max(a[k], b[k]) < -v - drift - w.thickness / 2,
      )
    )
      continue;
    const k =
      Math.abs(a[0] - b[0]) <= 1 ? 0 : Math.abs(a[1] - b[1]) <= 1 ? 1 : -1;
    if (k < 0) return;
    const c = (a[k] + b[k]) / 2,
      face = c - (Math.sign(c) * w.thickness) / 2;
    const lo = Math.min(a[1 - k], b[1 - k]),
      hi = Math.max(a[1 - k], b[1 - k]);
    if (lo >= half[1 - k] + drift || hi <= -half[1 - k] - drift) continue;
    // A T coming from the adjoining room may finish on the outside.
    // Ignore it only after checking against all four fitted inside faces.
    if (draft && (lo > -half[1 - k] + drift || hi < half[1 - k] - drift)) {
      returns.push({ k, face, lo, hi });
      continue;
    }
    if (Math.abs(Math.abs(face) - half[k]) > drift) return;
    edges[k * 2 + (c > 0 ? 1 : 0)].push({ face, lo, hi });
  }
  if (edges.some((e) => e.length !== 1)) return;
  const faces = edges.map((e) => e[0]);
  if (
    faces.some(
      (f, i) =>
        f.lo > faces[i < 2 ? 2 : 0].face || f.hi < faces[i < 2 ? 3 : 1].face,
    )
  )
    return;
  for (const r of returns) {
    const k = 2 * r.k,
      o = 2 - k;
    if (
      r.hi > faces[o].face &&
      r.lo < faces[o + 1].face &&
      r.face >= faces[k].face &&
      r.face <= faces[k + 1].face
    )
      return;
  }
  const [x0, x1, y0, y1] = faces.map((e) => e.face);
  const width = x1 - x0,
    depth = y1 - y0;
  if (
    (targets?.width && Math.abs(width - targets.width) > tolerance) ||
    (targets?.depth && Math.abs(depth - targets.depth) > tolerance) ||
    Math.min(width, depth) < 100 ||
    Math.max(width, depth) > 100000
  )
    return;
  return {
    ...z,
    width,
    depth,
    center: zonePoint(z, (x0 + x1) / 2, (y0 + y1) / 2),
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
    const otherConflict = model.issues.some(
      (j) =>
        j !== i && j.elementId === z.id && !j.resolved && printedDimension(j),
    );
    if (otherConflict) {
      if (dim.axis !== "width" || !only?.has(z.id)) continue;
      const joint = enclosedFit(model, z);
      if (
        joint &&
        joint.center.every((v) => Math.abs(v) <= 1e7) &&
        zoneFitsFloor(joint, level) &&
        !rooms.some(
          (r) =>
            r.id !== z.id &&
            r.levelId === z.levelId &&
            (zonesOverlap(joint, r) ||
              zonesOverlap(joint, proposals.get(r.id) ?? r)),
        )
      )
        proposals.set(z.id, joint);
      continue;
    }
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

// Use a printed cross dimension to set the array extent at a recess or open end.
// The span is deliberately untouched. Every station still needs two real hosts.
export function alignArrayExtent(model: BuildingModel, z: Zone): Zone {
  if (
    z.confirmed ||
    !z.inferred ||
    z.members ||
    z.spanAxis ||
    z.heightReview ||
    !z.evidence.length
  )
    return z;
  const alongWidth = z.width <= z.depth;
  const cross = alongWidth ? "depth" : "width",
    axis = alongWidth ? 1 : 0,
    other = 1 - axis;
  const target = z.printedClearMm?.[cross],
    half = z[cross] / 2,
    span = alongWidth ? z.width : z.depth;
  if (
    !target ||
    target < span ||
    target > 100000 ||
    Math.abs(target - 2 * half) > 152.4
  )
    return z;
  const anchors: number[] = [];
  for (const w of model.walls) {
    if (w.levelId !== z.levelId) continue;
    const a = zoneLocal(z, w.start),
      b = zoneLocal(z, w.end);
    if (Math.abs(a[axis] - b[axis]) > 1) continue;
    const lo = Math.min(a[other], b[other]),
      hi = Math.max(a[other], b[other]);
    // A return ending inside the adjacent wall thickness may appear to
    // touch the traced corner. Never ignore a line reaching a truss station.
    if (lo >= span / 2 - 25.4 || hi <= -span / 2 + 25.4) continue;
    const c = (a[axis] + b[axis]) / 2,
      face = c - (Math.sign(c) * w.thickness) / 2;
    if (Math.abs(face) > half + 152.4) continue;
    // A partial return, internal divider, or competing parallel face makes
    // this single-anchor correction ambiguous.
    if (
      Math.abs(Math.abs(face) - half) > 100 ||
      lo > -span / 2 + 25.4 ||
      hi < span / 2 - 25.4
    )
      return z;
    anchors.push(face);
  }
  if (anchors.length !== 1) return z;
  const edge = anchors[0],
    shift = edge - (Math.sign(edge) * target) / 2;
  // A recess can shorten the array at its free edge. Bound the printed
  // size change and the translation independently when the fixed edge is
  // already within one inch. Never extend into untraced space this way.
  const trimsRecess =
    target < 2 * half &&
    Math.abs(Math.abs(edge) - half) <= 25.4 &&
    Math.abs(shift) <= 100;
  if (!trimsRecess && Math.abs(shift) + Math.abs(target / 2 - half) > 152.4)
    return z;
  const next = {
    ...z,
    [cross]: target,
    center: zonePoint(z, axis === 0 ? shift : 0, axis === 1 ? shift : 0),
  };
  const level = model.levels.find((l) => l.id === z.levelId);
  if (
    !level ||
    !zoneFitsFloor(next, level) ||
    model.trussZones?.some(
      (r) => r.id !== z.id && r.levelId === z.levelId && zonesOverlap(r, next),
    )
  )
    return z;
  return next;
}

// A review-only fallback for traces that missed the first/last station.
// Require four actual walls, preserve span orientation, and never resize
// a user-edited layout or use an open seam as a room edge.
export function recoverEnclosedRoom(
  model: BuildingModel,
  z: Zone,
  draft: boolean | "outline" = false,
) {
  if (
    !z.inferred ||
    z.confirmed ||
    z.members ||
    z.spanAxis ||
    z.heightReview ||
    !z.evidence.length ||
    (!draft && z.heightUnresolved)
  )
    return;
  const fitted = enclosedFit(model, z, true, draft);
  if (!fitted || fitted.width <= fitted.depth !== z.width <= z.depth) return;
  const level = model.levels.find((l) => l.id === z.levelId);
  if (
    !level ||
    !zoneFitsFloor(fitted, level) ||
    model.trussZones?.some(
      (r) =>
        r.id !== z.id && r.levelId === z.levelId && zonesOverlap(fitted, r),
    )
  )
    return;
  return fitted;
}
