import { interiorReturn } from "./section-clearance";
import type { Inventory } from "./room-extraction";
import { ModelSchema, type BuildingModel, type WallData } from "./model";
import type { ShellDraftData } from "./shell";
import type { PageEvidence } from "./worker";
import { roomDimensionConflict } from "./room-measurements";
import { recoverEnclosedRoom } from "./room-dimensions";
import { adjustPartition } from "./partition-fit";
import { planTransform } from "./shell-detail";
import { zoneFitsFloor, zonesOverlap, type Zone } from "./trusses";

type Axis = 0 | 1;
type Reference = WallData["evidence"][number] & { region: number[] };
type Measure = {
  axis: Axis;
  lo: number;
  hi: number;
  at: number;
  mm: number;
  ref: Reference;
  chain?: boolean;
  partial?: boolean;
  arrows?: boolean;
  tipRuns?: Stroke[];
};
type Stroke = { axis: Axis; at: number; lo: number; hi: number };
type Floor = ShellDraftData["levels"][number];
const near = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance;
const opp = (a: Axis): Axis => (a === 0 ? 1 : 0);
function drawingData(
  page: PageEvidence,
  l: Floor,
  planId: string,
  sheet: string,
) {
  const geometry = page.drawingGeometry!;
  const transform = planTransform(l, page);
  const origin = transform([0, 0]),
    unit =
      l.scale!.lengthMm /
      Math.hypot(
        (l.scale!.end[0] - l.scale!.start[0]) * page.width,
        (l.scale!.end[1] - l.scale!.start[1]) * page.height,
      );
  const dims: Measure[] = [],
    strokes: Stroke[] = [];
  if (
    !Number.isFinite(unit) ||
    unit <= 0 ||
    geometry.runs.length > 12000 ||
    geometry.marks.length > 1500
  )
    return { dims, strokes };
  const tickLines = [
    ...(geometry.ticks ?? []).slice(0, 1500),
    ...(geometry.chainTicks ?? []).slice(0, 1500),
  ];
  const fine = geometry.runs.filter((r) => r[4] <= 0.5);
  for (const [axis, at, lo, hi, pen] of geometry.runs) {
    if (pen < (geometry.ticks?.length ? 0.6 : 0.7)) continue;
    strokes.push({
      axis,
      at: origin[opp(axis)] + at * unit,
      lo: origin[axis] + lo * unit,
      hi: origin[axis] + hi * unit,
    });
  }
  for (const { axis, inches, region } of geometry.marks) {
    const point = [
      ((region[0] + region[2]) * page.width) / 2,
      ((region[1] + region[3]) * page.height) / 2,
    ];
    const other = opp(axis),
      mm = inches * 25.4;
    // Both a nearby aligned text label and the full dimension line must
    // independently agree with the calibrated size. Exclude chain fragments.
    const ticks = tickLines.filter(
      ([k, a, b, c]) =>
        k === axis &&
        near(a, point[other], 14) &&
        near(
          (b + c) / 2,
          point[axis],
          Math.max(9, Math.min(22, 0.15 * (c - b))),
        ) &&
        near((c - b) * unit, mm, mm * 0.021),
    );
    const matches = ticks.length
      ? ticks
      : fine.filter(
          ([k, a, b, c]) =>
            k === axis &&
            near(a, point[other], 14) &&
            near((b + c) / 2, point[axis], 9) &&
            near((c - b) * unit, mm, mm * 0.021),
        );
    // Repeated extension lines are equivalent only with identical tips.
    if (
      !matches.length ||
      matches.some(
        (r) =>
          !near(r[2], matches[0][2], 0.05) || !near(r[3], matches[0][3], 0.05),
      )
    )
      continue;
    matches.sort(
      (a, b) => Math.abs(a[1] - point[other]) - Math.abs(b[1] - point[other]),
    );
    const [, a, b, c] = matches[0];
    dims.push({
      axis,
      chain: ticks.length > 0 && geometry.chainTicks?.includes(ticks[0]),
      lo: origin[axis] + b * unit,
      hi: origin[axis] + c * unit,
      at: origin[other] + a * unit,
      mm,
      ref: {
        sheet,
        planId,
        page: page.page,
        region,
        note:
          "PDF dimension " +
          Math.floor(inches / 12) +
          " ft " +
          (inches % 12) +
          (ticks.length
            ? " in verified between PDF tick marks."
            : " in verified against its dimension line."),
      },
    });
  }
  // Some drawing exports convert lettering to paths. The line and both
  // arrowheads can corroborate a cited value but cannot supply one alone.
  for (const [axis, at, lo, hi] of (geometry.arrows ?? []).slice(0, 1500)) {
    const box =
      axis === 0 ? [lo, at - 1, hi, at + 1] : [at - 1, lo, at + 1, hi];
    const region = box.map((x, i) =>
      Math.max(0, Math.min(1, x / (i % 2 ? page.height : page.width))),
    );
    dims.push({
      axis,
      at: origin[opp(axis)] + at * unit,
      lo: origin[axis] + lo * unit,
      hi: origin[axis] + hi * unit,
      mm: (hi - lo) * unit,
      arrows: true,
      ref: {
        sheet,
        planId,
        page: page.page,
        region,
        note: "Cited clear dimension agrees with the distance between PDF arrow tips.",
      },
    });
  }
  return { dims, strokes };
}

type Side = { w: WallData; face: number; lo: number; hi: number };
function sides(model: BuildingModel, z: Zone, k: Axis, tolerance = 200) {
  const other = opp(k),
    span = (k === 0 ? z.width : z.depth) / 2,
    reach = (k === 0 ? z.depth : z.width) / 2;
  const candidates: [Side[], Side[]] = [[], []];
  for (const w of model.walls) {
    if (w.levelId !== z.levelId || !near(w.start[k], w.end[k], 0.1)) continue;
    const lo = Math.min(w.start[other], w.end[other]),
      hi = Math.max(w.start[other], w.end[other]);
    if (
      Math.min(hi, z.center[other] + reach) -
        Math.max(lo, z.center[other] - reach) <
      100
    )
      continue;
    const dir = Math.sign(w.start[k] - z.center[k]);
    const face = w.start[k] - (dir * w.thickness) / 2;
    if (near(face, z.center[k] + dir * span, tolerance))
      candidates[dir > 0 ? 1 : 0].push({ w, lo, hi, face });
  }
  return candidates;
}
function pairedInk(
  strokes: Stroke[],
  axis: Axis,
  edge: number,
  dir: number,
  lo: number,
  hi: number,
) {
  const inside = strokes.filter(
    (r) =>
      r.axis === axis &&
      near(r.at, edge, 65) &&
      r.lo <= lo + 45 &&
      r.hi >= hi - 45,
  );
  if (inside.length !== 1) return;
  const pairs = strokes.filter(
    (r) =>
      r.axis === axis &&
      r.lo <= lo + 45 &&
      r.hi >= hi - 45 &&
      (r.at - inside[0].at) * dir >= 85 &&
      (r.at - inside[0].at) * dir <= 255,
  );
  if (pairs.length === 1) return { inner: inside[0], outer: pairs[0] };
}
type FaceCheck = {
  axis: Axis;
  sign: number;
  gap: number;
  target: number;
  room: string;
  measure: Measure;
  opposite: string;
};

// Two opposed clear dimensions terminate at different faces of the same
// partition. Measure the combined envelope without moving its centerline.
// The inferred envelope is not a specification for the stud profile.
function sharedEnvelope(
  model: BuildingModel,
  w: WallData,
  checks: FaceCheck[],
  ink: Stroke[],
) {
  if (
    checks.length !== 2 ||
    w.role !== "interior" ||
    !w.inferred ||
    w.topProfile?.length
  )
    return false;
  const [left, right] = checks.slice().sort((a, b) => b.sign - a.sign);
  const k = left.axis,
    o = opp(k);
  if (
    left.sign !== 1 ||
    right.sign !== -1 ||
    right.axis !== k ||
    left.room === right.room ||
    !near(w.start[k], w.end[k], 0.1) ||
    !w.evidence.some((e) => e.page === left.measure.ref.page)
  )
    return false;
  const lo = left.measure.hi,
    hi = right.measure.lo,
    thickness = hi - lo;
  const delta = (thickness - w.thickness) / 2;
  if (
    thickness < 85 ||
    thickness > 255 ||
    delta < 12.7 ||
    delta > 50.8 ||
    !near((lo + hi) / 2, w.start[k], 12.7) ||
    !checks.every(
      (q) => q.gap - q.target > 25.4 && near(q.gap - delta, q.target, 25.4),
    )
  )
    return false;
  const mid = (left.measure.at + right.measure.at) / 2;
  const lines = [lo, hi].map((at) =>
    ink.filter(
      (r) => r.axis === o && near(r.at, at, 5) && r.lo <= mid && r.hi >= mid,
    ),
  );
  if (lines.some((g) => g.length !== 1)) return false;
  const a = Math.max(...lines.map((g) => g[0].lo)),
    b = Math.min(...lines.map((g) => g[0].hi));
  if (
    b - a < Math.max(300, Math.abs(w.end[o] - w.start[o]) * 0.6) ||
    !checks.every((q) => q.measure.at >= a - 152.4 && q.measure.at <= b + 152.4)
  )
    return false;
  if (
    model.walls.some(
      (v) =>
        v !== w &&
        v.levelId === w.levelId &&
        near(v.start[k], v.end[k], 0.1) &&
        Math.abs(v.start[k] - w.start[k]) < (v.thickness + thickness) / 2 &&
        Math.min(v.start[o], v.end[o]) < Math.max(w.start[o], w.end[o]) &&
        Math.max(v.start[o], v.end[o]) > Math.min(w.start[o], w.end[o]),
    )
  )
    return false;
  w.thickness = thickness;
  w.evidence.push(
    ...checks.map((q) => ({
      ...q.measure.ref,
      note:
        "Opposing clear dimensions and paired wall lines imply a " +
        (thickness / 25.4).toFixed(2) +
        " in envelope. Verify finishes and local framing.",
    })),
  );
  return true;
}

// A small jamb conflict can be resolved only when a separate dimension
// corroborates the unit width and explicitly terminates on the drawn return.
function seatJamb(
  model: BuildingModel,
  host: WallData,
  k: Axis,
  along: number,
  thick: number,
  ink: { inner: Stroke; outer: Stroke },
  dimensions: Measure[],
) {
  if (
    !host.inferred ||
    host.topProfile?.length ||
    !near(host.start[opp(k)], host.end[opp(k)], 0.1)
  )
    return false;
  const sign = Math.sign(host.end[k] - host.start[k]),
    len = Math.abs(host.end[k] - host.start[k]);
  const hosted = model.openings.filter((op) => op.wallId === host.id);
  const touching = hosted.filter(
    (op) =>
      op.offset < along + thick / 2 && op.offset + op.width > along - thick / 2,
  );
  if (touching.length !== 1) return false;
  const door = touching[0];
  if (!door.inferred || door.kind !== "door") return false;
  const before = door.offset < along;
  const station = before ? along - thick / 2 - door.width : along + thick / 2;
  const direction = before ? -sign : sign;
  const edge =
    direction < 0
      ? Math.min(ink.inner.at, ink.outer.at)
      : Math.max(ink.inner.at, ink.outer.at);
  const marks = dimensions.filter(
    (d) =>
      !d.arrows &&
      d.axis === k &&
      near(d.mm, door.width, 1) &&
      near(direction < 0 ? d.hi : d.lo, edge, 5) &&
      near(d.at, host.start[opp(k)], 610) &&
      near(
        direction < 0 ? d.lo : d.hi,
        host.start[k] + sign * (station + (before ? 0 : door.width)),
        76.2,
      ) &&
      door.evidence.some((e) => e.page === d.ref.page),
  );
  if (
    marks.length !== 1 ||
    !near(station, door.offset, 25.4) ||
    hosted.some(
      (op) =>
        op !== door &&
        op.offset < station + door.width &&
        op.offset + op.width > station,
    )
  )
    return false;
  const extend = Math.max(0, -station, station + door.width - len);
  if (extend > 25.4) return false;
  const end = before ? "start" : "end",
    from = host[end][k],
    to = from + direction * extend;
  if (
    extend &&
    model.walls.some(
      (v) =>
        v !== host &&
        v.levelId === host.levelId &&
        Math.min(v.start[k], v.end[k]) - v.thickness / 2 <=
          Math.max(from, to) &&
        Math.max(v.start[k], v.end[k]) + v.thickness / 2 >=
          Math.min(from, to) &&
        Math.min(v.start[opp(k)], v.end[opp(k)]) <=
          host.start[opp(k)] + host.thickness / 2 &&
        Math.max(v.start[opp(k)], v.end[opp(k)]) >=
          host.start[opp(k)] - host.thickness / 2,
    )
  )
    return false;
  const ref = {
    ...marks[0].ref,
    note:
      "Inferred jamb aligned to dimensioned return by " +
      (Math.abs(station - door.offset) / 25.4).toFixed(2) +
      " in. Width retained. Check before approval.",
  };
  door.offset = station;
  host[end][k] = to;
  if (before) for (const op of hosted) op.offset += extend;
  door.evidence.push(ref);
  host.evidence.push(ref);
  return true;
}

// Recover a missing wall only where a real exterior return ends midway
// across a measured room and two uninterrupted PDF wall strokes continue
// to an existing crossing partition. Never bridge a doorway or open seam.
function completeReturn(
  model: BuildingModel,
  z: Zone,
  d: Measure,
  strokes: Stroke[],
  side: Side,
  index: 0 | 1,
  dimensions: Measure[],
) {
  const k = d.axis,
    o = opp(k),
    dir = index === 0 ? -1 : 1;
  const extent = (k === 0 ? z.depth : z.width) / 2;
  const w = side.w;
  if (
    w.role !== "exterior" ||
    !w.inferred ||
    z.heightUnresolved ||
    z.heightEstimated ||
    !w.evidence.some((e) => e.page === d.ref.page)
  )
    return;
  const toHigh =
    side.lo <= z.center[o] - extent + 100 &&
    side.hi < z.center[o] + extent - 200;
  const toLow =
    side.hi >= z.center[o] + extent - 100 &&
    side.lo > z.center[o] - extent + 200;
  if (!toHigh && !toLow) return;
  const corner = toHigh ? side.hi : side.lo;
  const hosts = sides(model, z, o)[toHigh ? 1 : 0].filter(
    (s) => s.lo <= side.face && s.hi >= side.face,
  );
  if (hosts.length !== 1) return;
  const host = hosts[0].w;
  if (
    host.role !== "interior" ||
    host.height < z.ceilingHeight ||
    w.height < z.ceilingHeight
  )
    return;
  const end = host.start[o],
    lo = Math.min(corner, end),
    hi = Math.max(corner, end);
  if (
    hi - lo < 300 ||
    hi - lo > 4000 ||
    !near(side.face, index === 0 ? d.lo : d.hi, 65)
  )
    return;
  const ink = pairedInk(
    strokes,
    o,
    side.face,
    dir,
    lo + (toHigh ? w.thickness : host.thickness) / 2,
    hi - (toHigh ? host.thickness : w.thickness) / 2,
  );
  if (!ink) return;
  const thick = Math.round(Math.abs(ink.inner.at - ink.outer.at));
  const position = side.face + (dir * thick) / 2;
  const along =
    (position - host.start[k]) * Math.sign(host.end[k] - host.start[k]);
  // A return cannot run through a door. At a near jamb keep a warning
  // unless a separate drawing dimension establishes the opening position.
  let jamb = 0;
  for (const opening of model.openings) {
    if (opening.wallId !== host.id) continue;
    const overlap =
      Math.min(along + thick / 2, opening.offset + opening.width) -
      Math.max(along - thick / 2, opening.offset);
    if (
      overlap > 25.4 ||
      (along >= opening.offset && along <= opening.offset + opening.width)
    )
      return;
    jamb = Math.max(jamb, overlap);
  }
  if (
    model.walls.some(
      (v) =>
        v.levelId === z.levelId &&
        v !== w &&
        v !== host &&
        Math.min(v.start[o], v.end[o]) < hi - 1 &&
        Math.max(v.start[o], v.end[o]) > lo + 1 &&
        Math.min(v.start[k], v.end[k]) < position + thick / 2 &&
        Math.max(v.start[k], v.end[k]) > position - thick / 2,
    )
  )
    return;
  const floor = model.levels.find((f) => f.id === z.levelId)!;
  const center: [number, number] =
    k === 0 ? [position, (lo + hi) / 2] : [(lo + hi) / 2, position];
  if (
    !zoneFitsFloor(
      {
        ...z,
        center,
        width: k === 0 ? thick : hi - lo,
        depth: k === 0 ? hi - lo : thick,
      },
      floor,
    )
  )
    return;
  const point = (n: number) => (k === 0 ? [position, n] : [n, position]);
  const id = "infill-" + z.id + "-" + k + "-" + index;
  if (id.length > 160 || model.walls.some((v) => v.id === id)) return;
  const ref = {
    ...d.ref,
    note: "Inferred continuation from paired floor-plan wall lines. Verify partition, thickness, height and bearing.",
  };
  const added: WallData = {
    id,
    label: (z.label + " return").slice(0, 240),
    levelId: z.levelId,
    role: "interior",
    inferred: true,
    thickness: thick,
    start: point(corner),
    end: point(end),
    height: z.ceilingHeight,
    evidence: [ref, ...z.evidence],
  };
  if (jamb > 0 && !seatJamb(model, host, k, along, thick, ink, dimensions))
    model.issues.push({
      id: "jamb-" + id,
      elementId: id,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        "Inferred return meets a door jamb with " +
        (jamb / 25.4).toFixed(2) +
        " in of face overlap. Check the opening and wall thickness before approval.",
    });
  model.walls.push(added);
  return added;
}
function matches(
  dims: Measure[],
  k: Axis,
  lo: number,
  hi: number,
  start: number,
  end: number,
) {
  const candidate = dims.filter(
    (d) =>
      d.axis === k &&
      near(d.lo, lo, 180) &&
      near(d.hi, hi, 180) &&
      d.at >= start - 65 &&
      d.at <= end + 65 &&
      near(d.mm, hi - lo, 240),
  );
  if (candidate.some((d) => d.chain)) return;
  if (candidate.some((d) => d.arrows) && candidate.length !== 1) return;
  if (new Set(candidate.map((d) => d.mm)).size !== 1) return;
  return candidate[0];
}

// A dimension outside the room can start on a wall datum instead of
// the finish face. Retain its raw value and derive a separate estimate
// only when a single pair of wall strokes straddles one tick, and the
// opposite tick lies directly on the opposing inside face.
function offsetDatum(
  dims: Measure[],
  ink: Stroke[],
  k: Axis,
  lo: number,
  hi: number,
  start: number,
  end: number,
  mm: number,
) {
  const chain = dims.filter(
    (d) =>
      d.chain &&
      d.axis === k &&
      near(d.mm, mm, 1) &&
      near(d.lo, lo, 210) &&
      near(d.hi, hi, 210) &&
      (d.at < start - 65 || d.at > end + 65) &&
      Math.min(Math.abs(d.at - start), Math.abs(d.at - end)) <
        Math.min(1800, (end - start) * 0.55),
  );
  if (chain.length !== 1) return;
  const d = chain[0];
  const lines = ink.filter(
    (s) =>
      s.axis === opp(k) &&
      Math.min(end, s.hi) - Math.max(start, s.lo) >=
        Math.max(300, (end - start) * 0.25),
  );
  const options: Measure[] = [];
  for (const sign of [1, -1]) {
    const at = sign === 1 ? d.lo : d.hi,
      far = sign === 1 ? d.hi : d.lo;
    if (
      !lines.some((s) => near(s.at, far, 5)) ||
      lines.some((s) => near(s.at, at, 10))
    )
      continue;
    const inside = new Set<number>();
    for (const s of lines) {
      const offset = sign * (s.at - at);
      if (offset < 35 || offset > 150) continue;
      if (
        lines.some(
          (r) =>
            near((s.at + r.at) / 2, at, 17) &&
            Math.min(r.hi, s.hi) - Math.max(r.lo, s.lo) >= 300 &&
            Math.abs(r.at - s.at) >= 85 &&
            Math.abs(r.at - s.at) <= 260,
        )
      )
        inside.add(s.at);
    }
    if (inside.size !== 1) continue;
    const face = [...inside][0],
      clear = (d.mm * Math.abs(far - face)) / (d.hi - d.lo);
    if (!near(clear, hi - lo, 150)) continue;
    options.push({
      ...d,
      lo: Math.min(face, far),
      hi: Math.max(face, far),
      mm: clear,
      ref: {
        ...d.ref,
        note:
          d.ref.note +
          " One tick falls within the wall. Estimated clear span " +
          (clear / 25.4).toFixed(2) +
          " in from inside faces. Check both endpoints.",
      },
    });
  }
  return options.length === 1 ? options[0] : undefined;
}

// An extension ending on the back of a short pier across a recess
// measures the full recess, not a clear bearing span. Never infer a
// continuous end from the pier. Preserve the printed dimension as evidence.
function recessDatum(m: Measure, ink: Stroke[], start: number, end: number) {
  if (m.arrows || m.chain || end - start < 2 * m.mm) return;
  const lines = ink.filter(
    (r) => r.axis === opp(m.axis) && r.lo <= m.at && r.hi >= m.at,
  );
  const candidates: Measure[] = [];
  for (const dir of [1, -1]) {
    const at = dir === 1 ? m.lo : m.hi,
      far = dir === 1 ? m.hi : m.lo;
    const back = lines.filter((r) => near(r.at, at, 5));
    if (
      back.length !== 1 ||
      back[0].hi - back[0].lo < 300 ||
      back[0].hi - back[0].lo > 0.3 * (end - start)
    )
      continue;
    if (
      !lines.some(
        (r) => near(r.at, far, 5) && r.lo <= start + 150 && r.hi >= end - 150,
      )
    )
      continue;
    const fronts = lines.filter(
      (r) =>
        near(r.lo, back[0].lo, 5) &&
        near(r.hi, back[0].hi, 5) &&
        dir * (r.at - at) >= 85 &&
        dir * (r.at - at) <= 255,
    );
    if (fronts.length !== 1) continue;
    const face = fronts[0].at,
      clear = (m.mm * Math.abs(far - face)) / (m.hi - m.lo);
    candidates.push({
      ...m,
      lo: Math.min(face, far),
      hi: Math.max(face, far),
      mm: clear,
      partial: true,
      ref: {
        ...m.ref,
        note:
          m.ref.note +
          " The dimension ends on the back of a short return. Estimated local clearance " +
          (clear / 25.4).toFixed(2) +
          " in. Verify the full opening and wall before adding trusses.",
      },
    });
  }
  if (candidates.length === 1) return candidates[0];
}

function verifyDimensions(
  inventory: Inventory,
  l: Floor,
  p: PageEvidence,
  dims: Measure[],
  strokes: Stroke[],
  scaled: Map<string, Measure[]>,
  planId: string,
  locked: boolean,
) {
  const found = new Map<string, Measure[]>();
  const toModel = planTransform(l, p);
  for (const [i, r] of inventory.rooms.entries()) {
    if (r.levelId !== l.id || !r.evidence.some((e) => e.page === p.page))
      continue;
    for (const [j, part] of r.parts.entries()) {
      if (
        part.corners.length !== 4 ||
        part.corners.some(
          (pt) => pt.length !== 2 || pt.some((n) => n < 0 || n > 1),
        )
      )
        continue;
      const [a, b, c, d] = part.corners.map(toModel);
      if (
        !near(a[0], d[0], 1) ||
        !near(b[0], c[0], 1) ||
        !near(a[1], b[1], 1) ||
        !near(c[1], d[1], 1)
      )
        continue;
      const key = "r" + i + "-p" + j;
      for (const k of [0, 1] as const) {
        const other = opp(k);
        let m = matches(
          dims,
          k,
          Math.min(a[k], c[k]),
          Math.max(a[k], c[k]),
          Math.min(a[other], c[other]),
          Math.max(a[other], c[other]),
        );
        const dim = k === 0 ? part.clearWidth : part.clearDepth;
        const recess =
          m && !locked && r.parts.length > 1
            ? recessDatum(
                m,
                strokes,
                Math.min(a[other], c[other]),
                Math.max(a[other], c[other]),
              )
            : undefined;
        if (recess && (!dim.valueMm || near(dim.valueMm, m!.mm, 25.4))) {
          const id = "room-" + planId + "-" + key;
          scaled.set(id, [...(scaled.get(id) ?? []), recess]);
          r.note += " " + recess.ref.note;
          dim.estimated = true;
          dim.valueMm = recess.mm;
          dim.evidence = [recess.ref, ...dim.evidence].slice(0, 8);
          continue;
        }
        if (!m) {
          if (
            locked ||
            r.parts.length !== 1 ||
            dim.estimated ||
            !dim.valueMm ||
            !dim.evidence.some((e) => e.page === p.page)
          )
            continue;
          const span = offsetDatum(
            dims,
            strokes,
            k,
            Math.min(a[k], c[k]),
            Math.max(a[k], c[k]),
            Math.min(a[other], c[other]),
            Math.max(a[other], c[other]),
            dim.valueMm,
          );
          if (span) {
            const id = "room-" + planId + "-" + key;
            scaled.set(id, [...(scaled.get(id) ?? []), span]);
            r.note += " " + span.ref.note;
            dim.estimated = true;
            dim.valueMm = span.mm;
            dim.evidence = [span.ref, ...dim.evidence].slice(0, 8);
          }
          continue;
        }
        // A scale-derived span can flag a missed label but cannot move walls
        // or become a printed measurement. Require both arrow tips to meet
        // wall ink and to be close to the original clear-room trace.
        if (m.arrows && !dim.valueMm) {
          const mark = m;
          const tipRuns = [mark.lo, mark.hi].map((edge) =>
            strokes.filter(
              (s) =>
                s.axis === other &&
                near(s.at, edge, 5) &&
                s.hi - s.lo >= 250 &&
                s.lo <= mark.at + 50.8 &&
                s.hi >= mark.at - 50.8,
            ),
          );
          const low = Math.abs(mark.lo - Math.min(a[k], c[k])),
            high = Math.abs(mark.hi - Math.max(a[k], c[k]));
          if (
            (Math.max(low, high) <= 76.2 ||
              (r.parts.length > 1 &&
                Math.min(low, high) <= 25.4 &&
                Math.max(low, high) <= 180)) &&
            tipRuns.every((r) => r.length === 1)
          ) {
            const id = "room-" + planId + "-" + key;
            scaled.set(id, [
              ...(scaled.get(id) ?? []),
              {
                ...mark,
                tipRuns: tipRuns.map((r) => r[0]),
                ref: {
                  ...mark.ref,
                  note: "Approximate span between dimension arrows. Verify the printed value.",
                },
              },
            ]);
          }
          continue;
        }
        if (m.arrows) {
          if (
            !dim.valueMm ||
            dim.estimated ||
            !dim.evidence.some((e) => e.page === p.page) ||
            !near(dim.valueMm, m.mm, Math.min(25.4, m.mm * 0.01))
          )
            continue;
          m = { ...m, mm: dim.valueMm };
        }
        // A dropped inch suffix on a long measurement can differ by more
        // than 180 mm. Accept only native text tied to a calibrated line
        // when both traced endpoints independently agree within four inches.
        if (
          dim.valueMm &&
          Math.abs(dim.valueMm - m.mm) > 180 &&
          (m.arrows ||
            r.parts.length !== 1 ||
            !dim.evidence.some((e) => e.page === p.page) ||
            !near(dim.valueMm, m.mm, Math.min(304.8, m.mm * 0.05) + 1e-6) ||
            !near(m.lo, Math.min(a[k], c[k]), 101.6) ||
            !near(m.hi, Math.max(a[k], c[k]), 101.6))
        )
          continue;
        if (dim.valueMm !== null && Math.abs(dim.valueMm - m.mm) > 1) {
          r.note +=
            " Original reading " +
            (dim.valueMm / 25.4).toFixed(1) +
            " in. " +
            m.ref.note;
        }
        dim.valueMm = m.mm;
        dim.estimated = false;
        dim.evidence = [m.ref, ...dim.evidence].slice(0, 8);
        found.set(key, [...(found.get(key) ?? []), m]);
      }
    }
  }
  return found;
}

// When a dimension line ends at a pair of dark parallel strokes, allow the
// free end of a straight inferred wall to finish exactly at that PDF endpoint.
function finishEnds(m: BuildingModel, z: Zone, d: Measure, runs: Stroke[]) {
  const k = d.axis,
    o = opp(k);
  for (const group of sides(m, z, o)) {
    if (group.length !== 1) continue;
    const side = group[0],
      w = side.w;
    if (
      w.role !== "interior" ||
      !w.inferred ||
      w.topProfile?.length ||
      !w.evidence.some((e) => e.page === d.ref.page)
    )
      continue;
    for (const high of [true, false]) {
      const key = w.start[k] > w.end[k] === high ? "start" : "end";
      const pos = w[key][k],
        target = high ? d.hi : d.lo,
        sign = high ? 1 : -1;
      if ((target - pos) * sign <= 0 || !near(target, pos, 80)) continue;
      const ends = runs.filter(
        (r) =>
          r.axis === k &&
          near(r.at, w.start[o], w.thickness / 2 + 100) &&
          near(high ? r.hi : r.lo, target, 25.4) &&
          r.hi - r.lo > 250,
      );
      if (
        ends.length !== 2 ||
        !near(high ? ends[0].hi : ends[0].lo, high ? ends[1].hi : ends[1].lo, 1)
      )
        continue;
      if (
        !near(Math.abs(ends[0].at - ends[1].at), w.thickness, 65) ||
        !near((ends[0].at + ends[1].at) / 2, w.start[o], 100)
      )
        continue;
      const next = high ? ends[0].hi : ends[0].lo,
        delta = (next - pos) * sign;
      if (delta <= 0 || delta > 80) continue;
      if (
        m.walls.some(
          (v) =>
            v !== w &&
            v.levelId === z.levelId &&
            Math.min(v.start[k], v.end[k]) <= Math.max(next, pos) + 1 &&
            Math.max(v.start[k], v.end[k]) >= Math.min(next, pos) - 1 &&
            Math.min(v.start[o], v.end[o]) <= w.start[o] + 1 &&
            Math.max(v.start[o], v.end[o]) >= w.start[o] - 1,
        )
      )
        continue;
      if (key === "start")
        for (const op of m.openings) if (op.wallId === w.id) op.offset += delta;
      w[key][k] = next;
      w.evidence.push({
        ...d.ref,
        note: "Inferred free end aligned to two coincident PDF stroke ends. Verify support.",
      });
    }
  }
}
function alignFaces(
  m: BuildingModel,
  z: Zone,
  d: Measure,
  strokes: Stroke[],
  allowed: (id: string, shift: number) => boolean,
) {
  const k = d.axis,
    o = opp(k);
  const groups = sides(m, z, k);
  for (const g of groups) {
    // A verified continuation supplies a single fixed, flush face.
    if (
      g.length === 2 &&
      near(g[0].face, g[1].face, 0.1) &&
      g.some((s) => s.w.id.startsWith("infill-")) &&
      g.some((s) => s.w.role === "exterior") &&
      near(Math.max(g[0].lo, g[1].lo), Math.min(g[0].hi, g[1].hi), 0.1)
    ) {
      g.splice(
        g.findIndex((s) => s.w.role === "interior"),
        1,
      );
    }
  }
  if (groups.some((g) => g.length !== 1)) return m;
  const [a, b] = groups.map((g) => g[0]);
  const gap = b.face - a.face,
    change = d.mm - gap;
  if (
    Math.abs(change) <= 25.4 ||
    Math.abs(change) > (d.arrows ? 152.4 : 100) ||
    !near(a.face, d.lo, d.arrows ? 152.4 : 130) ||
    !near(b.face, d.hi, d.arrows ? 152.4 : 130)
  )
    return m;
  // Moving one face must be supported by a visible wall stroke at each
  // dimension endpoint. If two partitions qualify, prefer the closer fit.
  if (
    ![d.lo, d.hi].every((edge) =>
      strokes.some(
        (s) =>
          s.axis === o &&
          near(s.at, edge, 25.4) &&
          s.hi >= d.at - 914.4 &&
          s.lo <= d.at + 914.4 &&
          s.hi - s.lo >= 250 &&
          s.lo <= z.center[o] + (o === 0 ? z.width : z.depth) / 2 &&
          s.hi >= z.center[o] - (o === 0 ? z.width : z.depth) / 2,
      ),
    )
  )
    return m;
  const choices = [
    { s: a, delta: -change, target: d.lo },
    { s: b, delta: change, target: d.hi },
  ].filter(
    (q) =>
      q.s.w.role === "interior" &&
      q.s.w.inferred &&
      allowed(q.s.w.id, q.delta) &&
      near(q.s.face + q.delta, q.target, d.arrows ? 25.4 : 110) &&
      q.s.w.evidence.some((e) => e.page === d.ref.page),
  );
  choices.sort(
    (u, v) =>
      Math.abs(u.s.face + u.delta - u.target) -
      Math.abs(v.s.face + v.delta - v.target),
  );
  for (const { s, delta } of choices) {
    try {
      return adjustPartition(
        m,
        s.w.id,
        k,
        delta,
        {
          ...d.ref,
          note:
            d.ref.note +
            " Inferred wall shifted " +
            (delta / 25.4).toFixed(2) +
            " in to match inside faces. Check adjoining rooms.",
        },
        d.arrows ? "paired-dimension-arrows" : "pdf-dimension",
      );
    } catch {
      continue;
    }
  }
  return m;
}
// A stepped exterior can end on an interior partition. Never count the
// short exterior leg as full support. Recover a displaced continuation
// only with an opposed clear size, two long wall lines and one attached
// return. Leave complex junctions and walls with openings for review.
function recoverRecess(
  model: BuildingModel,
  z: Zone,
  d: Measure,
  ink: Stroke[],
  protectedIds: Set<string>,
) {
  const k = d.axis,
    o = opp(k),
    cross = k === 0 ? z.depth : z.width;
  const faces = sides(model, z, k);
  if (faces.some((g) => g.length !== 1)) return;
  const [a, b] = faces.map((g) => g[0]);
  if (
    !near(b.face - a.face, d.mm, 25.4) ||
    !near(a.face, d.lo, 25.4) ||
    !near(b.face, d.hi, 25.4)
  )
    return;
  const stub = a.w.role === "exterior" ? a : b;
  const farSide = a === stub ? b : a;
  if (
    stub.w.role !== "exterior" ||
    stub.hi - stub.lo > cross * 0.25 ||
    stub.w.topProfile?.length ||
    farSide.lo > z.center[o] - cross / 2 ||
    farSide.hi < z.center[o] + cross / 2 ||
    !stub.w.evidence.some((e) => e.page === d.ref.page)
  )
    return;
  const target = stub.w.start[k],
    loEdge = z.center[o] - cross / 2,
    hiEdge = loEdge + cross;
  const dir = stub.hi < z.center[o] ? 1 : -1,
    inside = a === stub ? 1 : -1;
  const nearEnd = dir === 1 ? stub.lo : stub.hi,
    join = dir === 1 ? stub.hi : stub.lo;
  if (!near(nearEnd, dir === 1 ? loEdge : hiEdge, 152.4)) return;
  const candidates = model.walls.filter(
    (w) =>
      w.levelId === z.levelId &&
      w.role === "interior" &&
      near(w.start[k], w.end[k], 0.1) &&
      (w.start[k] - target) * inside > 152.4 &&
      (w.start[k] - target) * inside <= 406.4 &&
      [w.start, w.end].some((p) => near(p[o], nearEnd, 0.1)),
  );
  if (candidates.length !== 1) return;
  const wall = candidates[0];
  if (
    !wall.inferred ||
    wall.topProfile?.length ||
    protectedIds.has(wall.id) ||
    !wall.evidence.some((e) => e.page === d.ref.page) ||
    model.openings.some((op) => op.wallId === wall.id)
  )
    return;
  const first = near(wall.start[o], nearEnd, 0.1) ? "start" : "end",
    last = first === "start" ? "end" : "start";
  const end = wall[last][o],
    length = (end - join) * dir;
  if (
    length < 1200 ||
    (dir === 1 ? end < hiEdge : end > loEdge) ||
    (d.at - join) * dir <= 0 ||
    (end - d.at) * dir <= 0
  )
    return;
  const lo = Math.min(join, end),
    hi = Math.max(join, end);
  const lines = ink.filter(
    (r) => r.axis === o && r.lo <= lo + 150 && r.hi >= hi - 150,
  );
  if (lines.some((r) => near(r.at, wall.start[k], wall.thickness / 2 + 25.4)))
    return;
  if (
    ![-1, 1].every(
      (s) =>
        lines.filter((r) => near(r.at, target + (s * stub.w.thickness) / 2, 19))
          .length === 1,
    )
  )
    return;
  const low = Math.min(wall.start[k], target),
    high = Math.max(wall.start[k], target);
  const connected = model.walls.filter(
    (w) =>
      w.levelId === z.levelId &&
      w !== wall &&
      w !== stub.w &&
      Math.max(w.start[k], w.end[k]) >= low - 0.1 &&
      Math.min(w.start[k], w.end[k]) <= high + 0.1 &&
      Math.max(w.start[o], w.end[o]) >= Math.min(nearEnd, end) - 0.1 &&
      Math.min(w.start[o], w.end[o]) <= Math.max(nearEnd, end) + 0.1,
  );
  const touches = (w: WallData, at: number) =>
    near(w.start[o], at, 0.1) && near(w.end[o], at, 0.1);
  if (
    connected.length !== 3 ||
    ![nearEnd, join].every((x) =>
      connected.some(
        (w) =>
          w.role === "exterior" &&
          touches(w, x) &&
          [w.start, w.end].some((p) => near(p[k], target, 0.1)),
      ),
    )
  )
    return;
  const ret = connected.find((w) => w.role === "interior" && touches(w, end));
  if (
    !ret ||
    !ret.inferred ||
    ret.topProfile?.length ||
    protectedIds.has(ret.id)
  )
    return;
  const edge = near(ret.start[k], wall.start[k], 0.1) ? "start" : "end",
    other = edge === "start" ? "end" : "start";
  const shift = (wall.start[k] - target) * inside;
  if (
    !near(ret[edge][k], wall.start[k], 0.1) ||
    (ret[other][k] - wall.start[k]) * inside <= 0
  )
    return;
  const level = model.levels.find((l) => l.id === z.levelId)!;
  const width = shift + stub.w.thickness;
  const center: [number, number] = [0, 0];
  center[k] = (low + high) / 2;
  center[o] = (lo + hi) / 2;
  if (
    !zoneFitsFloor(
      {
        ...z,
        center,
        width: k === 0 ? width : length,
        depth: k === 0 ? length : width,
      },
      level,
    )
  )
    return;
  const source = {
    ...d.ref,
    note:
      "Paired wall lines continue a stepped exterior. Inferred partition realigned by " +
      (shift / 25.4).toFixed(2) +
      " in. Verify junction and adjoining spaces.",
  };
  wall[first][o] = join;
  wall.start[k] = wall.end[k] = target;
  wall.thickness = stub.w.thickness;
  if (edge === "start")
    for (const op of model.openings)
      if (op.wallId === ret.id) op.offset += shift;
  ret[edge][k] = target;
  wall.evidence.push(source);
  ret.evidence.push(source);
  return [wall.id, ret.id];
}

// Solve two adjacent, dimensioned bays together. The common partition
// must have actual ink on each side. Keep the two outer walls fixed when
// possible, otherwise move just one free outer end of the chain.
function pairedBays(
  input: BuildingModel,
  w: WallData,
  checks: Map<string, FaceCheck[]>,
  strokes: Stroke[],
  fixed: Set<string>,
) {
  const pair = checks.get(w.id);
  if (
    pair?.length !== 2 ||
    w.role !== "interior" ||
    !w.inferred ||
    w.topProfile?.length
  )
    return;
  const [a, b] = [...pair].sort((a, b) => b.sign - a.sign);
  if (
    a.sign !== 1 ||
    b.sign !== -1 ||
    a.axis !== b.axis ||
    a.room === b.room ||
    a.measure.arrows ||
    b.measure.arrows
  )
    return;
  const k = a.axis,
    o = opp(k);
  const left = input.walls.find((x) => x.id === a.opposite),
    right = input.walls.find((x) => x.id === b.opposite);
  if (
    !left ||
    !right ||
    fixed.has(w.id) ||
    [left, w, right].some(
      (x) => !x.evidence.some((e) => e.page === a.measure.ref.page),
    )
  )
    return;
  const gap = b.measure.lo - a.measure.hi;
  if (gap < 85 || gap > 255 || !near(gap, w.thickness, 20)) return;
  if (
    !pair.every((q) =>
      [q.measure.lo, q.measure.hi].every((at) =>
        strokes.some(
          (s) =>
            s.axis === o &&
            near(s.at, at, 6) &&
            s.hi - s.lo > 300 &&
            s.lo <= q.measure.at + 450 &&
            s.hi >= q.measure.at - 450,
        ),
      ),
    )
  )
    return;
  const da =
      a.target -
      (w.start[k] - left.start[k] - (w.thickness + left.thickness) / 2),
    db =
      right.start[k] -
      w.start[k] -
      (w.thickness + right.thickness) / 2 -
      b.target;
  if (Math.max(Math.abs(da), Math.abs(db)) <= 25.4) return;
  const src = [
    left.start[k] + left.thickness / 2,
    w.start[k] - w.thickness / 2,
    w.start[k] + w.thickness / 2,
    right.start[k] - right.thickness / 2,
  ];
  const dest = [a.measure.lo, a.measure.hi, b.measure.lo, b.measure.hi];
  // Balance rounding error between two fixed anchors. If that is impossible,
  // constrain both clear sizes exactly and carry the residual to a free end.
  const options = near(da, db, 50.8)
    ? [[0, (da + db) / 2, 0]]
    : [
        [0, da, da - db],
        [db - da, db, 0],
      ];
  for (const move of options) {
    if (
      !move.every((x) => Math.abs(x) <= 100) ||
      !src.every((x, i) => near(x + move[[0, 1, 1, 2][i]], dest[i], 65))
    )
      continue;

    let candidate = input;
    try {
      for (const [i, p] of [left, w, right].entries()) {
        if (Math.abs(move[i]) < 0.01) continue;
        if (
          fixed.has(p.id) ||
          p.topProfile?.length ||
          (p !== w &&
            checks
              .get(p.id)
              ?.some(
                (c) =>
                  !pair.includes(c) &&
                  c.room !== a.room &&
                  c.room !== b.room &&
                  Math.abs(c.gap + c.sign * move[i] - c.target) > 25.4,
              ))
        )
          throw Error("Conflicting adjacent bay");
        const r = (i === 2 ? b : a).measure.ref;
        candidate = adjustPartition(
          candidate,
          p.id,
          k,
          move[i],
          {
            ...r,
            note:
              r.note +
              " Reconciled adjacent clear sizes " +
              (a.target / 25.4).toFixed(2) +
              " and " +
              (b.target / 25.4).toFixed(2) +
              " in. Check shared partition.",
          },
          "verified-endpoints",
        );
      }
      return { model: candidate, anchors: [left.id, w.id, right.id] };
    } catch {
      continue;
    }
  }
}

// A stepped perimeter may already supply the first few inches of a room
// side. Remove only the duplicate part of an inferred interior wall, with
// its replacement face flush to the drawn exterior return. Preserve the
// absolute station of every hosted opening.
function trimDuplicateReturn(
  input: BuildingModel,
  s: Side,
  k: Axis,
  edge: number,
  delta: number,
  ref: Reference,
) {
  const w = s.w,
    o = opp(k);
  const ends = input.walls.filter(
    (v) =>
      v.levelId === w.levelId &&
      v.role === "exterior" &&
      near(v.start[k], v.end[k], 0.1) &&
      near(
        v.start[k] +
          s.face -
          w.start[k] +
          (Math.sign(s.face - w.start[k]) * (v.thickness - w.thickness)) / 2,
        edge,
        6,
      ) &&
      near(s.face + delta, edge, 6) &&
      !v.topProfile?.length &&
      Math.min(s.hi, Math.max(v.start[o], v.end[o])) -
        Math.max(s.lo, Math.min(v.start[o], v.end[o])) >
        0,
  );
  if (ends.length !== 1) return input;
  const v = ends[0],
    low = Math.min(v.start[o], v.end[o]),
    high = Math.max(v.start[o], v.end[o]);
  const fromLow = near(s.lo, low, 0.1);
  if (!fromLow && !near(s.hi, high, 0.1)) return input;
  const cut = high - low;
  if (
    cut > 305 ||
    cut > (s.hi - s.lo) * 0.15 ||
    input.openings.some((p) => p.wallId === v.id)
  )
    return input;
  const end = near(w.start[o], fromLow ? s.lo : s.hi, 0.1) ? "start" : "end";
  const station = fromLow ? high : low;
  if (
    input.walls.some(
      (q) =>
        q.levelId === w.levelId &&
        q.id !== w.id &&
        q.id !== v.id &&
        (["start", "end"] as const).some(
          (t) =>
            near(q[t][k], w.start[k], 0.1) &&
            q[t][o] >= low - 0.1 &&
            q[t][o] <= high + 0.1,
        ),
    )
  )
    return input;
  const model = structuredClone(input),
    wall = model.walls.find((q) => q.id === w.id)!;
  wall[end][o] = station;
  for (const p of model.openings)
    if (p.wallId === w.id) {
      if (end === "start") p.offset -= cut;
      if (p.offset < 0 || p.offset + p.width > s.hi - s.lo - cut) return input;
    }
  wall.evidence.push({
    ...ref,
    note: "Trimmed duplicate interior extension at the flush exterior return. Verify the junction.",
  });
  return model;
}

// Fit the printed distance only with independent ink at both endpoints.
function fitEndpoints(
  model: BuildingModel,
  z: Zone,
  d: Measure,
  strokes: Stroke[],
  locked: Set<string>,
  checks: Map<string, FaceCheck[]>,
) {
  const k = d.axis,
    o = opp(k),
    half = (k === 0 ? z.depth : z.width) / 2;
  const groups = sides(model, z, k).map((g) =>
    g.filter(
      (s) =>
        s.lo <= z.center[o] - half + 152.4 &&
        s.hi >= z.center[o] + half - 152.4,
    ),
  );
  if (groups.some((g) => g.length !== 1)) return;
  const [a, b] = groups.map((g) => g[0]);
  const change = d.mm - (b.face - a.face);
  if (Math.abs(change) <= 25.4 || Math.abs(change) > 203.2) return;
  const targets = [d.lo, d.hi];
  const sidesHere = [a, b];
  if (
    !sidesHere.every(
      (s, i) =>
        near(s.face, targets[i], 180) &&
        s.w.evidence.some((e) => e.page === d.ref.page) &&
        strokes.some(
          (r) =>
            r.axis === o &&
            near(r.at, targets[i], 6) &&
            r.hi - r.lo >= 300 &&
            r.hi >= d.at - 914.4 &&
            r.lo <= d.at + 914.4 &&
            Math.min(r.hi, z.center[o] + half) -
              Math.max(r.lo, z.center[o] - half) >=
              250,
        ),
    )
  )
    return;
  const canMove = (s: Side, delta: number) => {
    if (Math.abs(delta) < 0.01) return true;
    if (
      locked.has(s.w.id) ||
      s.w.role !== "interior" ||
      !s.w.inferred ||
      s.w.topProfile?.length ||
      Math.abs(delta) > 180
    )
      return false;
    return (checks.get(s.w.id) ?? []).every((q) => {
      if (q.room === z.id) return true;
      const other = model.walls.find((w) => w.id === q.opposite);
      if (!other) return false;
      const gap =
        q.sign * (s.w.start[k] - other.start[k]) -
        (s.w.thickness + other.thickness) / 2;
      return (
        Math.abs(gap + q.sign * delta - q.target) <=
        Math.max(25.4, Math.abs(gap - q.target)) + 0.001
      );
    });
  };
  const error = (u: number) =>
    Math.max(Math.abs(a.face + u - d.lo), Math.abs(b.face + u + change - d.hi));
  const mid = (d.lo - a.face + d.hi - b.face - change) / 2;
  // Shared walls can have a measured bay on either side. Retain a
  // correction only when it agrees with every affected clear dimension.
  const flush = sides(model, z, k).flatMap((g, i) =>
    g
      .filter((s) => s.w.role === "exterior" && near(s.face, targets[i], 6))
      .map((s) => s.face - sidesHere[i].face - i * change),
  );
  const options = (
    d.arrows
      ? flush.length
        ? flush
        : [mid]
      : [0, -change, mid, d.lo - a.face, d.hi - b.face - change]
  ).filter(
    (u) =>
      error(u) <= (d.arrows ? 25.4 : 65) &&
      canMove(a, u) &&
      canMove(b, u + change),
  );
  options.sort((x, y) => error(x) - error(y));
  for (const u of options) {
    let candidate = model;
    try {
      for (const [s, delta] of [
        [a, u],
        [b, u + change],
      ] as const) {
        if (Math.abs(delta) < 0.01) continue;
        if (d.arrows)
          candidate = trimDuplicateReturn(
            candidate,
            s,
            k,
            s === a ? d.lo : d.hi,
            delta,
            d.ref,
          );
        candidate = adjustPartition(
          candidate,
          s.w.id,
          k,
          delta,
          {
            ...d.ref,
            note:
              d.ref.note +
              " Matched both wall strokes. Inferred partition moved " +
              (delta / 25.4).toFixed(2) +
              " in. Verify adjacent rooms.",
          },
          "verified-endpoints",
        );
      }
      return {
        model: candidate,
        faces: sidesHere
          .filter((_, i) => Math.abs(u + i * change) > 0.01)
          .map((s) => s.w.id),
      };
    } catch {
      continue;
    }
  }
}

// Solve remaining clear widths together. A shift recommended by one bay
// alone can make a second measurement worse. Recompute every residual from
// the current walls, and require ALL affected observations to pass.
function balanceBays(
  model: BuildingModel,
  wall: WallData,
  checks: Map<string, FaceCheck[]>,
  ink: Stroke[],
  fixed: Set<string>,
) {
  const list = checks.get(wall.id);
  if (
    !list ||
    list.length < 2 ||
    list.length > 8 ||
    wall.role !== "interior" ||
    !wall.inferred ||
    wall.topProfile?.length
  )
    return;
  const k = list[0].axis;
  if (
    list.some((c) => c.axis !== k || c.measure.arrows) ||
    !list.some((c) => c.sign !== list[0].sign)
  )
    return;
  const target = (w: WallData, c: FaceCheck) => {
    const v = model.walls.find((x) => x.id === c.opposite)!;
    return (
      c.sign * (c.target + (w.thickness + v.thickness) / 2) -
      (w.start[k] - v.start[k])
    );
  };
  const moves = list.map((c) => target(wall, c)),
    low = Math.min(...moves),
    high = Math.max(...moves);
  if (
    Math.max(Math.abs(low), Math.abs(high)) <= 25.4 ||
    high - low > 76.2 + 0.00001
  )
    return;
  if (
    !list.every((c) => {
      const tip = c.sign === 1 ? c.measure.hi : c.measure.lo;
      return (
        wall.evidence.some((e) => e.page === c.measure.ref.page) &&
        ink.some(
          (r) =>
            r.axis === opp(k) &&
            near(r.at, tip, 6) &&
            r.hi - r.lo > 300 &&
            r.lo < c.measure.at + 914.4 &&
            r.hi > c.measure.at - 914.4,
        )
      );
    })
  )
    return;
  const candidates: { wall: WallData; delta: number }[][] = [];
  if (high - low <= 50.8 + 0.00001)
    candidates.push([{ wall, delta: (low + high) / 2 }]);
  else if (list.length === 2) {
    // The third constraint is the movement of the outer partition.
    // Distribute the closure error equally between the three constraints.
    for (const [i, c] of list.entries()) {
      const end = model.walls.find((v) => v.id === c.opposite)!;
      const delta = (moves[1 - i] - moves[i]) / 3;
      if (
        end.role !== "interior" ||
        !end.inferred ||
        end.topProfile?.length ||
        fixed.has(end.id)
      )
        continue;
      const edge = c.sign === 1 ? c.measure.lo : c.measure.hi;
      if (
        !near(end.start[k] + (c.sign * end.thickness) / 2 + delta, edge, 50.8)
      )
        continue;
      if (
        !ink.some(
          (r) =>
            r.axis === opp(k) &&
            near(r.at, edge, 6) &&
            r.lo < c.measure.at + 150 &&
            r.hi > c.measure.at - 150,
        )
      )
        continue;
      candidates.push([
        { wall, delta: moves[1 - i] - delta },
        { wall: end, delta },
      ]);
    }
  }
  for (const set of candidates) {
    if (
      set.some(
        ({ wall: w, delta }) =>
          Math.abs(delta) > 100 ||
          (checks.get(w.id) ?? []).some((c) => {
            const other = set.find((m) => m.wall.id === c.opposite)?.delta ?? 0;
            return (
              Math.abs(target(w, c) - delta + other) > 25.4 + 0.00001 ||
              !near(
                w.start[k] + delta - (c.sign * w.thickness) / 2,
                c.sign === 1 ? c.measure.hi : c.measure.lo,
                100,
              )
            );
          }),
      )
    )
      continue;
    let next = model;
    try {
      for (const { wall: w, delta } of set) {
        if (Math.abs(delta) < 0.001) continue;
        const basis = list.find((q) => q.opposite === w.id) ?? list[0];
        next = adjustPartition(
          next,
          w.id,
          k,
          delta,
          {
            ...basis.measure.ref,
            note:
              basis.measure.ref.note +
              " Balanced " +
              list.length +
              " adjacent clear dimensions. Inferred shift " +
              (delta / 25.4).toFixed(2) +
              " in. Verify the connected walls.",
          },
          "enclosed-end",
        );
      }
      return next;
    } catch {
      continue;
    }
  }
}

// When a drawing shows both sides of a partition, distinguish the wall
// thickness from a centerline error. Reject multiple plausible envelopes.
function measuredSkin(
  ink: Stroke[],
  d: Measure,
  sign: number,
  w: WallData,
  lo: number,
  hi: number,
) {
  const edge = sign < 0 ? d.lo : d.hi;
  const lines = ink.filter(
    (r) => r.axis === opp(d.axis) && r.lo <= hi && r.hi >= lo,
  );
  const sizes = new Set<number>();
  for (const r of lines.filter((r) => near(r.at, edge, 5))) {
    for (const s of lines) {
      const size = (sign * (s.at - r.at) * d.mm) / (d.hi - d.lo);
      if (
        size < 85 ||
        size > 255 ||
        size >= w.thickness - 10 ||
        w.thickness - size > 60
      )
        continue;
      if (
        Math.min(s.hi, r.hi, hi) - Math.max(s.lo, r.lo, lo) <
        Math.max(450, 0.2 * (hi - lo))
      )
        continue;
      sizes.add(Math.round(size * 10) / 10);
    }
  }
  if (sizes.size === 1) return [...sizes][0];
}

// Preserve the space on the far side of a partition. A second short
// dimension across a recess can locate its far jamb, but that jamb is
// not evidence of a continuous support.
function preserveRecess(
  next: BuildingModel,
  edge: WallData,
  k: Axis,
  dir: number,
  dims: Measure[],
  ink: Stroke[],
  checks: Map<string, FaceCheck[]>,
  fixed: Set<string>,
) {
  const o = opp(k),
    lo = Math.min(edge.start[o], edge.end[o]),
    hi = Math.max(edge.start[o], edge.end[o]);
  const shifted = next.walls.find((w) => w.id === edge.id)!;
  const start = edge.start[k] + (dir * edge.thickness) / 2;
  const end = shifted.start[k] + (dir * shifted.thickness) / 2;
  if (dir * (end - start) <= 25.4) return next;
  const adjacent = dims.filter(
    (d) =>
      d.axis === k &&
      d.at > lo &&
      d.at < hi &&
      near(dir === 1 ? d.lo : d.hi, end, 50) &&
      recessDatum(d, ink, lo, hi),
  );
  if (!adjacent.length) return next;
  if (adjacent.length !== 1) return;
  const d = adjacent[0],
    far = dir === 1 ? d.hi : d.lo;
  const supports = next.walls.filter(
    (v) =>
      v.id !== edge.id &&
      v.levelId === edge.levelId &&
      near(v.start[k], v.end[k], 0.1) &&
      near(v.start[k] + (dir * v.thickness) / 2, far, 65) &&
      Math.min(v.start[o], v.end[o]) <= lo + 1 &&
      Math.max(v.start[o], v.end[o]) >= hi - 1,
  );
  if (supports.length !== 1) return;
  const v = supports[0];
  if (
    v.role !== "interior" ||
    !v.inferred ||
    v.topProfile?.length ||
    fixed.has(v.id) ||
    !v.evidence.some((e) => e.page === d.ref.page)
  )
    return;
  const local = recessDatum(d, ink, lo, hi)!;
  const thickness = Math.round((d.mm - local.mm) * 10) / 10;
  if (
    thickness < 85 ||
    thickness >= v.thickness ||
    v.thickness - thickness > 60
  )
    return;
  const axis = far - (dir * thickness) / 2;
  // Intersect the tick registration tolerance with all neighboring
  // measured bays, and never reduce existing clearance.
  const clearance = dir * (v.start[k] - start) - v.thickness / 2;
  let min = axis - 25.4,
    max = axis + 25.4;
  const threshold = end + dir * (clearance + thickness / 2);
  if (dir === 1) min = Math.max(min, threshold);
  else max = Math.min(max, threshold);
  for (const c of checks.get(v.id) ?? []) {
    const wall = next.walls.find((a) => a.id === c.opposite)!;
    const target =
      wall.start[k] + c.sign * (c.target + (wall.thickness + thickness) / 2);
    min = Math.max(min, target - 25.4);
    max = Math.min(max, target + 25.4);
  }
  const clearTarget = end + dir * (local.mm + thickness / 2);
  min = Math.max(min, clearTarget - 25.4);
  max = Math.min(max, clearTarget + 25.4);
  if (min > max) return;
  const center = (min + max) / 2;
  if (!near(dir * (center - end) - thickness / 2, local.mm, 25.4)) return;
  v.thickness = thickness;
  return adjustPartition(
    next,
    v.id,
    k,
    center - v.start[k],
    {
      ...local.ref,
      note:
        local.ref.note +
        " Fitted the adjoining jamb. Verify the opening before review.",
    },
    "verified-endpoints",
  );
}

function measuredEnvelopes(
  input: BuildingModel,
  z: Zone,
  d: Measure,
  ink: Stroke[],
  checks: Map<string, FaceCheck[]>,
  fixed: Set<string>,
  dims: Measure[],
) {
  if (d.arrows || d.chain) return;
  const k = d.axis,
    o = opp(k),
    ends = sides(input, z, k);
  if (ends.some((g) => g.length !== 1)) return;
  const pair = ends.map((g) => g[0]);
  const diff = d.mm - (pair[1].face - pair[0].face);
  if (diff <= 25.4 || diff > 203.2) return;
  const half = (k === 0 ? z.depth : z.width) / 2;
  if (
    pair.some(
      (s, i) =>
        !near(s.face, i ? d.hi : d.lo, 180) ||
        s.lo > z.center[o] - half + 152.4 ||
        s.hi < z.center[o] + half - 152.4,
    )
  )
    return;
  let model = structuredClone(input);
  const shifts: number[] = [];
  for (const [i, s] of pair.entries()) {
    const w = model.walls.find((w) => w.id === s.w.id)!;
    const sign = i ? 1 : -1,
      edge = i ? d.hi : d.lo;
    if (w.role === "exterior") {
      if (
        !near(s.face, edge, 65) ||
        !ink.some(
          (r) =>
            r.axis === o &&
            near(r.at, edge, 5) &&
            r.lo <= d.at + 500 &&
            r.hi >= d.at - 500,
        )
      )
        return;
      shifts.push(0);
      continue;
    }
    if (
      w.role !== "interior" ||
      !w.inferred ||
      w.topProfile?.length ||
      fixed.has(w.id) ||
      !w.evidence.some((e) => e.page === d.ref.page)
    )
      return;
    const thickness = measuredSkin(
      ink,
      d,
      sign,
      w,
      z.center[o] - half,
      z.center[o] + half,
    );
    if (!thickness) return;
    w.thickness = thickness;
    w.evidence.push({
      ...d.ref,
      note:
        d.ref.note +
        " Inferred wall envelope " +
        thickness +
        " mm from calibrated paired strokes. Verify the wall build-up.",
    });
    shifts.push(edge + (sign * thickness) / 2 - w.start[k]);
  }
  const gap = () => {
    const [a, b] = pair.map((s) => model.walls.find((w) => w.id === s.w.id)!);
    return b.start[k] - a.start[k] - (a.thickness + b.thickness) / 2;
  };
  const residual = d.mm - (gap() + shifts[1] - shifts[0]);
  const free = pair.findIndex(
    (s, i) =>
      s.w.role === "interior" &&
      Math.abs(shifts[i]) <= 100 &&
      Math.abs(shifts[i]) >= Math.abs(shifts[1 - i]),
  );
  if (free < 0) return;
  // Divide the registration residual among the printed measurement and movable faces.
  shifts[free] = Math.max(
    -100,
    Math.min(
      100,
      shifts[free] +
        ((free ? 1 : -1) * residual) /
          (1 + pair.filter((s) => s.w.role === "interior").length),
    ),
  );
  try {
    for (const [i, s] of pair.entries()) {
      if (s.w.role === "exterior") continue;
      if (Math.abs(shifts[i]) < 0.1) return;
      model = adjustPartition(
        model,
        s.w.id,
        k,
        shifts[i],
        {
          ...d.ref,
          note:
            d.ref.note +
            " Fitted partition centerline to measured faces. Review adjacent rooms.",
        },
        "enclosed-end",
      );
    }
    for (const [i, s] of pair.entries()) {
      const kept = preserveRecess(
        model,
        s.w,
        k,
        i ? 1 : -1,
        dims,
        ink,
        checks,
        fixed,
      );
      if (!kept) return;
      model = kept;
    }
  } catch {
    return;
  }
  if (!near(gap(), d.mm, 25.4)) return;
  for (const s of pair) {
    const w = model.walls.find((x) => x.id === s.w.id)!;
    if (w.role === "exterior") continue;
    for (const c of checks.get(w.id) ?? []) {
      const v = model.walls.find((x) => x.id === c.opposite)!;
      const after =
        (w.start[k] - v.start[k]) * c.sign - (w.thickness + v.thickness) / 2;
      if (!near(after, c.target, 25.4)) return;
    }
  }
  return model;
}

export function reconcilePlan(
  source: Inventory,
  base: BuildingModel,
  calibration: ShellDraftData,
  pages: PageEvidence[],
  planId: string,
  allow: boolean,
  compile: (d: Inventory, m: BuildingModel) => BuildingModel,
) {
  const inventory = structuredClone(source);
  const byLevel = new Map<string, Stroke[]>();
  const dimensions = new Map<string, Measure[]>();
  const bounds = new Map<string, Measure[]>();
  const scaled = new Map<string, Measure[]>();
  let model = ModelSchema.parse(base);
  const locked =
    !allow ||
    !!base.trussZones?.length ||
    !!base.roomMeasurements?.length ||
    !!base.framingAssemblies?.length;
  for (const l of calibration.levels) {
    const p = pages.find((v) => v.page === l.planPage);
    if (
      !p ||
      !p.drawingGeometry ||
      (!p.drawingGeometry.marks.length && !p.drawingGeometry.arrows?.length) ||
      p.drawingGeometry.version !== 1 ||
      !l.scale ||
      l.rotationDegrees !== 0
    )
      continue;
    const { dims, strokes } = drawingData(
      p,
      l,
      planId,
      calibration.sheets.find((v) => v.page === p.page)?.sheet ??
        "PDF " + p.page,
    );
    byLevel.set(l.id, strokes);
    dimensions.set(l.id, dims);
    const marks = verifyDimensions(
      inventory,
      l,
      p,
      dims,
      strokes,
      scaled,
      planId,
      locked,
    );
    if (locked || !marks.size) continue;
    const zones = compile(inventory, model).trussZones ?? [];
    // Index the independently dimensioned rooms on each side of a shared
    // partition. A shift may not invalidate a clear size in a neighboring bay.
    const faceChecks = new Map<string, FaceCheck[]>();
    const measured = (z: Zone) =>
      marks.get(z.id.slice(("room-" + planId + "-").length));
    for (const z of zones) {
      if (z.levelId !== l.id || z.rotation !== 0) continue;
      for (const d of measured(z) ?? []) {
        const [a, b] = sides(model, z, d.axis);
        if (a.length !== 1 || b.length !== 1) continue;
        for (const [sign, id] of [
          [-1, a[0].w.id],
          [1, b[0].w.id],
        ] as const) {
          const checks = faceChecks.get(id) ?? [];
          checks.push({
            axis: d.axis,
            sign,
            gap: b[0].face - a[0].face,
            target: d.mm,
            room: z.id,
            measure: d,
            opposite: sign === 1 ? a[0].w.id : b[0].w.id,
          });
          faceChecks.set(id, checks);
        }
      }
    }
    const changes = new Set<string>();
    const fixedFaces = new Set<string>();
    for (const w of model.walls) {
      const checks = faceChecks.get(w.id);
      if (
        !checks ||
        changes.size >= 24 ||
        fixedFaces.has(w.id) ||
        checks.some((c) => changes.has(c.opposite))
      )
        continue;
      if (sharedEnvelope(model, w, checks, strokes)) {
        changes.add(w.id);
        fixedFaces.add(w.id);
        for (const q of checks) fixedFaces.add(q.opposite);
      }
    }
    const urgency = (w: WallData) =>
      Math.max(
        0,
        ...(faceChecks.get(w.id) ?? []).map((q) => Math.abs(q.gap - q.target)),
      );
    for (const w of [...model.walls].sort((a, b) => urgency(b) - urgency(a))) {
      if (changes.size >= 24) break;
      const pair = pairedBays(model, w, faceChecks, strokes, fixedFaces);
      if (!pair) continue;
      const moved = pair.model.walls.filter(
        (w, i) => w.evidence.length !== model.walls[i].evidence.length,
      );
      if (changes.size + moved.length > 24) continue;
      for (const wall of moved) changes.add(wall.id);
      for (const id of pair.anchors) fixedFaces.add(id);
      model = pair.model;
    }
    for (const z of zones) {
      if (z.levelId !== l.id || z.rotation !== 0 || changes.size >= 24)
        continue;
      const measures = measured(z);
      if (!measures) continue;
      bounds.set(z.id, measures);
      if (z.heightUnresolved) continue;

      for (const d of measures) {
        if (model.walls.length >= 2999) continue;
        let proposal = ModelSchema.parse(model);
        const ends = sides(proposal, z, d.axis);
        if (ends.some((g) => g.some((s) => fixedFaces.has(s.w.id)))) continue;
        const singleArrow = d.arrows && measures.length !== 2;
        if (
          singleArrow &&
          !ends.flat().some(({ w }) => (faceChecks.get(w.id) ?? []).length > 1)
        )
          continue;
        if (!z.heightUnresolved && !d.arrows && measures.length === 2) {
          for (const index of [0, 1] as const)
            if (ends[index].length === 1 && ends[opp(index)].length === 1)
              completeReturn(
                proposal,
                z,
                d,
                strokes,
                ends[index][0],
                index,
                dims,
              );
          finishEnds(proposal, z, d, strokes);
        }
        proposal = alignFaces(proposal, z, d, strokes, (id, shift) => {
          const others = (faceChecks.get(id) ?? []).filter(
            (q) => q.room !== z.id && q.axis === d.axis,
          );
          if (singleArrow && (!others.length || Math.abs(shift) > 100))
            return false;
          return others.every((q) =>
            near(q.gap + q.sign * shift, q.target, 25.4),
          );
        });
        const moved = proposal.walls.filter(
          (w, i) =>
            w.evidence.length !== (model.walls[i]?.evidence.length ?? -1),
        );
        if (!moved.length || changes.size + moved.length > 24) continue;
        for (const w of moved) {
          changes.add(w.id);
          const original = model.walls.find((v) => v.id === w.id);
          if (
            !original ||
            (original.start[d.axis] !== w.start[d.axis] &&
              original.end[d.axis] !== w.end[d.axis])
          )
            fixedFaces.add(w.id);
        }
        model = proposal;
      }
    }
    for (const z of zones) {
      if (
        z.levelId !== l.id ||
        z.rotation !== 0 ||
        z.heightUnresolved ||
        changes.size > 22
      )
        continue;
      for (const d of measured(z) ?? []) {
        const ids = recoverRecess(model, z, d, strokes, changes);
        for (const id of ids ?? []) changes.add(id);
      }
    }
    // Allow up to 16 additional affected segments (including returns)
    // after the first 24, only with verified endpoints.
    // Re-evaluate current faces after each change. A missing ceiling
    // height does not invalidate a horizontal dimension.
    for (const z of zones) {
      if (z.levelId !== l.id || z.rotation !== 0 || changes.size >= 40)
        continue;
      const measurements = measured(z) ?? [];
      for (const d of measurements) {
        if (d.arrows) {
          const ends = sides(model, z, d.axis);
          const stepped =
            measurements.length === 2 &&
            ends.some(
              (g) =>
                g.some((s) => s.w.role === "exterior") &&
                g.some((s) => s.w.role === "interior"),
            );
          // An additional opposing, cited arrow dimension in the next bay
          // can confirm the partition even if the cross axis is unlabeled.
          const common = ends.some(
            (g, i) =>
              g.length === 1 &&
              faceChecks
                .get(g[0].w.id)
                ?.some(
                  (q) =>
                    q.room !== z.id &&
                    q.sign === (i === 0 ? 1 : -1) &&
                    q.measure.arrows &&
                    near(
                      i === 0 ? d.lo - q.measure.hi : q.measure.lo - d.hi,
                      g[0].w.thickness,
                      15,
                    ) &&
                    Math.abs(g[0].face - (i === 0 ? d.lo : d.hi)) > 25.4,
                ),
          );
          if (!stepped && !common) continue;
        }
        const result = fitEndpoints(
          model,
          z,
          d,
          strokes,
          fixedFaces,
          faceChecks,
        );
        if (!result) continue;
        const moved = result.model.walls.filter(
          (w, i) => w.evidence.length !== model.walls[i].evidence.length,
        );
        if (changes.size + moved.length > 40) continue;
        for (const w of moved) changes.add(w.id);
        for (const id of result.faces) fixedFaces.add(id);
        model = result.model;
      }
    }
    const accept = (proposal?: BuildingModel) => {
      if (!proposal) return;
      const moved = proposal.walls.filter(
        (w, i) => w.evidence.length !== model.walls[i].evidence.length,
      );
      if (new Set([...changes, ...moved.map((w) => w.id)]).size > 40) return;
      for (const w of moved) changes.add(w.id);
      model = proposal;
    };
    for (const id of faceChecks.keys()) {
      const w = model.walls.find((x) => x.id === id)!;
      accept(balanceBays(model, w, faceChecks, strokes, fixedFaces));
    }
    for (const z of zones) {
      if (z.levelId !== l.id || z.rotation !== 0) continue;
      for (const d of measured(z) ?? [])
        accept(
          measuredEnvelopes(model, z, d, strokes, faceChecks, fixedFaces, dims),
        );
    }
    if (changes.size)
      model.issues.push({
        id: "wall-fit-" + planId + "-" + l.id,
        elementId: l.id,
        severity: "warning",
        resolved: false,
        resolution: "",
        message:
          changes.size +
          " wall segments adjusted from PDF lines and printed clear dimensions. Review added partitions, connected rooms and bearing before relying on the preview.",
      });
  }
  return { inventory, model, bounds, scaled, locked, byLevel, dimensions };
}

// Correct an unmeasured neighbor that strays across a continuous wall
// into a dimensioned room. Only trim, never extend or invent a support.
function trimAcrossFace(model: BuildingModel, measured: Zone, other: Zone) {
  if (
    !other.inferred ||
    other.confirmed ||
    other.members ||
    other.heightReview ||
    other.rotation !== 0 ||
    other.spanAxis ||
    !other.heightUnresolved
  )
    return;
  const options: Zone[] = [];
  for (const k of [0, 1] as const) {
    const o = opp(k),
      key = k === 0 ? "width" : "depth",
      cross = k === 0 ? "depth" : "width";
    if (other.printedClearMm?.[key]) continue;
    const dir = Math.sign(other.center[k] - measured.center[k]);
    const side = sides(model, measured, k)[dir > 0 ? 1 : 0];
    if (side.length !== 1) continue;
    const { w, face, lo, hi } = side[0];
    if (
      !near(face, measured.center[k] + (dir * measured[key]) / 2, 1) ||
      lo > other.center[o] - other[cross] / 2 ||
      hi < other.center[o] + other[cross] / 2 ||
      w.role !== "interior" ||
      w.topProfile?.length ||
      w.height < measured.ceilingHeight
    )
      continue;
    const excess =
      other[key] / 2 - (other.center[k] - face) * dir + w.thickness;
    if (
      excess <= w.thickness ||
      excess > Math.min(508, other[key] * 0.2) ||
      other[key] - excess < 100
    )
      continue;
    const next = { ...other, center: [...other.center] as [number, number] };
    next[key] -= excess;
    next.center[k] += (dir * excess) / 2;
    if (excess > 304.8) {
      const opposite = sides(model, next, k)[dir > 0 ? 1 : 0];
      if (
        opposite.length !== 1 ||
        !near(opposite[0].face, next.center[k] + (dir * next[key]) / 2, 76.2) ||
        opposite[0].lo > other.center[o] - other[cross] / 2 ||
        opposite[0].hi < other.center[o] + other[cross] / 2
      )
        continue;
    }
    if (!zonesOverlap(next, measured)) options.push(next);
  }
  return options.length === 1 ? options[0] : undefined;
}

// A stepped room can wrap around a separate enclosure. Locate the L from
// the two real, perpendicular wall segments and move the two sides of
// the artificial seam together. The seam never becomes a supporting wall.
function alignSteps(model: BuildingModel) {
  const rooms = model.trussZones ?? [];
  const editable = (r: Zone) =>
    r.inferred &&
    !r.confirmed &&
    !r.members &&
    !r.spanAxis &&
    !r.heightReview &&
    r.rotation === 0;
  for (const [i, main] of rooms.entries()) {
    if (!main.roomId || !editable(main)) continue;
    const siblings = rooms.filter(
      (o) =>
        o !== main && o.levelId === main.levelId && o.roomId === main.roomId,
    );
    if (siblings.length !== 1 || !editable(siblings[0])) continue;
    const ext = siblings[0],
      floor = model.levels.find((l) => l.id === main.levelId);
    if (!floor) continue;
    for (const k of [0, 1] as const) {
      const o = opp(k),
        key = k === 0 ? "width" : "depth",
        cross = k === 0 ? "depth" : "width";
      if (
        main[cross] - ext[cross] < 300 ||
        main.printedClearMm?.[key] ||
        ext.printedClearMm?.[key] ||
        ext.printedClearMm?.[cross]
      )
        continue;
      const dir = Math.sign(ext.center[k] - main.center[k]),
        back = Math.sign(main.center[o] - ext.center[o]);
      const seam = main.center[k] + (dir * main[key]) / 2,
        turn = ext.center[o] + (back * ext[cross]) / 2;
      if (
        !back ||
        !dir ||
        !near(seam, ext.center[k] - (dir * ext[key]) / 2, 1) ||
        !near(
          ext.center[o] - (back * ext[cross]) / 2,
          main.center[o] - (back * main[cross]) / 2,
          1,
        )
      )
        continue;
      const pairs = [];
      for (const a of sides(model, main, k, 304.8)[dir > 0 ? 1 : 0]) {
        const end = back > 0 ? a.lo : a.hi;
        if (
          !near(a.face, seam, 304.8) ||
          !near(end, turn, 180) ||
          back * ((back > 0 ? a.hi : a.lo) - main.center[o]) < main[cross] / 2
        )
          continue;
        for (const b of sides(model, ext, o)[back > 0 ? 1 : 0]) {
          if (
            a.w.role !== "interior" ||
            b.w.role !== "interior" ||
            !near(b.w.start[o], end, 1) ||
            !near(dir > 0 ? b.lo : b.hi, a.w.start[k], 1) ||
            dir * ((dir > 0 ? b.hi : b.lo) - ext.center[k]) < ext[key] / 2
          )
            continue;
          pairs.push({ a, b });
        }
      }
      if (pairs.length !== 1) continue;
      const { a, b } = pairs[0],
        delta = a.face - seam,
        shift = b.face - turn;
      if (
        Math.abs(delta) > main[key] * 0.2 ||
        Math.abs(shift) > ext[cross] * 0.2 ||
        Math.max(Math.abs(delta), Math.abs(shift)) < 0.1
      )
        continue;
      const left = structuredClone(main),
        right = structuredClone(ext);
      left[key] += dir * delta;
      left.center[k] += delta / 2;
      right[key] -= dir * delta;
      right.center[k] += delta / 2;
      right[cross] += back * shift;
      right.center[o] += shift / 2;
      if (
        [left, right].some(
          (z) =>
            Math.min(z.width, z.depth) < 100 ||
            !zoneFitsFloor(z, floor) ||
            rooms.some(
              (r) =>
                r !== main &&
                r !== ext &&
                r.levelId === z.levelId &&
                zonesOverlap(z, r),
            ),
        )
      )
        continue;
      rooms[i] = left;
      rooms[rooms.indexOf(ext)] = right;
      model.issues.push({
        id: "step-" + main.id,
        elementId: main.id,
        severity: "warning",
        resolved: false,
        resolution: "",
        message:
          "Aligned two parts of a stepped room to a modeled wall corner. Check the shared edge. It cannot support a truss.",
      });
      break;
    }
  }
}

// When a printed dimension is absent, only adjust a traced edge to a
// unique continuous face. Reject adjacent stubs, intervening walls and
// competing alignments. Never resize a previously reviewed zone.
function alignUnmeasured(model: BuildingModel, z: Zone) {
  if (
    !z.inferred ||
    z.confirmed ||
    z.rotation !== 0 ||
    z.members ||
    z.spanAxis ||
    z.heightReview
  )
    return;
  const next = structuredClone(z);
  for (const k of [0, 1] as const) {
    const o = opp(k),
      key = k === 0 ? "width" : "depth",
      cross = k === 0 ? "depth" : "width";
    if (z.printedClearMm?.[key]) continue;
    const group = sides(model, z, k);
    for (const index of [0, 1] as const) {
      const g = group[index];
      if (g.length !== 1) continue;
      const s = g[0],
        dir = index ? 1 : -1,
        delta = s.face - z.center[k] - (dir * z[key]) / 2;
      if (
        !near(delta, 0, Math.min(152.4, z[key] * 0.1)) ||
        s.lo > z.center[o] - z[cross] / 2 ||
        s.hi < z.center[o] + z[cross] / 2 ||
        s.w.topProfile?.length
      )
        continue;
      next[key] += dir * delta;
      next.center[k] += delta / 2;
    }
  }
  if (
    next.width === z.width &&
    next.depth === z.depth &&
    next.center.every((x, i) => x === z.center[i])
  )
    return;
  if (
    Math.min(next.width, next.depth) < 100 ||
    z.width <= z.depth !== next.width <= next.depth
  )
    return;
  // An edge must never move through a divider, even a short perpendicular return.
  for (const w of model.walls) {
    if (w.levelId !== z.levelId) continue;
    const vertical = near(w.start[0], w.end[0], 0.1),
      horizontal = near(w.start[1], w.end[1], 0.1);
    if (
      ([0, 1] as const).every((k) => {
        const h =
          (k === 0 ? next.width : next.depth) / 2 +
          ((k === 0 ? vertical : horizontal) ? w.thickness / 2 : 0);
        return (
          Math.min(w.start[k], w.end[k]) < next.center[k] + h - 0.1 &&
          Math.max(w.start[k], w.end[k]) > next.center[k] - h + 0.1
        );
      })
    )
      return;
  }
  const level = model.levels.find((l) => l.id === z.levelId);
  if (
    level &&
    zoneFitsFloor(next, level) &&
    !model.trussZones?.some(
      (r) => r !== z && r.levelId === z.levelId && zonesOverlap(r, next),
    )
  )
    return next;
}

// A dimensioned recess marks the end of the wider part of a stepped room.
// Move only an existing common seam, never an external edge or a support.
// The narrow leg must lie wholly outside the stroke at the dimension tip.
function alignRecessSeam(model: BuildingModel, z: Zone, m: Measure) {
  const rooms = model.trussZones ?? [],
    k = m.axis,
    o = opp(k);
  const key = k === 0 ? "width" : "depth",
    cross = k === 0 ? "depth" : "width";
  if (
    z.confirmed ||
    z.members ||
    !z.inferred ||
    z.heightReview ||
    z.spanAxis ||
    z.rotation !== 0 ||
    !z.printedClearMm?.[cross] ||
    z.printedClearMm[key] ||
    z[key] < z[cross] ||
    !near(z[cross], z.printedClearMm[cross], 25.4) ||
    m.mm <= z[cross]
  )
    return;
  const level = model.levels.find((l) => l.id === z.levelId);
  if (!level) return;
  const options = [];
  for (const dir of [-1, 1]) {
    const edge = z.center[k] + (dir * z[key]) / 2,
      anchor = z.center[k] - (dir * z[key]) / 2;
    const target = dir > 0 ? m.hi : m.lo,
      delta = target - edge;
    if (
      !near(anchor, dir > 0 ? m.lo : m.hi, 25.4) ||
      Math.abs(delta) > 180 ||
      dir * delta > 0
    )
      continue;
    const line = m.tipRuns?.[dir > 0 ? 1 : 0];
    if (!line || line.hi - line.lo >= z[cross] - 0.1) continue;
    const neighbors = rooms.filter(
      (r) =>
        r !== z &&
        r.roomId === z.roomId &&
        r.levelId === z.levelId &&
        r.rotation === 0 &&
        near(r.center[k] - (dir * r[key]) / 2, edge, 1),
    );
    if (neighbors.length !== 1) continue;
    const other = neighbors[0];
    if (
      !other.inferred ||
      other.confirmed ||
      other.members ||
      other.heightReview ||
      other.spanAxis ||
      other.printedClearMm?.[key] ||
      other[cross] >= z[cross] ||
      Math.abs(other.center[o] - z.center[o]) + other[cross] / 2 >
        z[cross] / 2 + 1
    )
      continue;
    const gap = Math.max(
      other.center[o] - other[cross] / 2 - line.hi,
      line.lo - other.center[o] - other[cross] / 2,
    );
    if (gap < -50.8 || gap > 152.4) continue;
    const main = structuredClone(z),
      leg = structuredClone(other);
    main[key] += dir * delta;
    leg[key] -= dir * delta;
    main.center[k] += delta / 2;
    leg.center[k] += delta / 2;
    if (
      main[key] <= main[cross] ||
      zonesOverlap(main, leg) ||
      !zoneFitsFloor(leg, level) ||
      rooms.some(
        (t) =>
          t !== z &&
          t !== other &&
          t.levelId === z.levelId &&
          zonesOverlap(t, leg),
      )
    )
      continue;
    options.push({ main, leg, other });
  }
  if (options.length === 1) {
    const { main, leg, other } = options[0];
    Object.assign(z, main);
    Object.assign(other, leg);
    const evidence = {
      ...m.ref,
      note: "Open room seam aligned to the dimensioned recess. Confirm both parts separately.",
    };
    z.evidence.push(evidence);
    other.evidence.push(evidence);
  }
}

// Different traces of a T-shaped room can put the entire long leg in
// one rectangle. Only divide at a measured cross-passage with two real
// wall ends. The through passage owns the intersection exactly once.
// Neither new seam is a wall. Each bay still needs both end supports.
function alignJunctions(model: BuildingModel) {
  const rooms = model.trussZones ?? [];
  for (const z of [...rooms]) {
    if (rooms.length >= 500 || model.issues.length >= 5000) break;
    const siblings = rooms.filter(
      (r) => r.levelId === z.levelId && r.roomId === z.roomId,
    );
    if (
      siblings.length !== 2 ||
      siblings.some(
        (r) =>
          r.rotation !== 0 ||
          !r.inferred ||
          r.confirmed ||
          r.members ||
          r.heightReview ||
          r.spanAxis ||
          r.heightUnresolved ||
          r.kind !== z.kind ||
          r.upperLevelId !== z.upperLevelId ||
          r.ceilingHeight !== z.ceilingHeight ||
          r.heightEstimated !== z.heightEstimated ||
          !r.evidence.length ||
          roomDimensionConflict(model, r),
      )
    )
      continue;
    const cross = siblings.find((r) => r !== z)!;
    const k: Axis = z.width < z.depth ? 0 : 1,
      o = opp(k);
    const short = k === 0 ? "width" : "depth",
      long = k === 0 ? "depth" : "width";
    if (
      !z.printedClearMm?.[short] ||
      !cross.printedClearMm?.[long] ||
      z.printedClearMm[long] ||
      cross.printedClearMm[short] ||
      z.scaledClearMm?.[long] ||
      cross.scaledClearMm?.[short] ||
      cross[short] < 2 * cross[long]
    )
      continue;
    const dir = Math.sign(cross.center[k] - z.center[k]);
    const gap =
      dir * (cross.center[k] - z.center[k]) - (cross[short] + z[short]) / 2;
    if (!dir || gap < 0 || gap > 100) continue;
    const lo = z.center[o] - z[long] / 2,
      hi = z.center[o] + z[long] / 2;
    const a = cross.center[o] - cross[long] / 2,
      b = cross.center[o] + cross[long] / 2;
    if (a - lo <= z[short] || hi - b <= z[short]) continue;
    const edges = sides(model, z, k, 25.4),
      index = dir === 1 ? 1 : 0;
    const [left, right] = edges[index].slice().sort((p, q) => p.lo - q.lo);
    const opposite = edges[opp(index)];
    if (
      edges[index].length !== 2 ||
      opposite.length !== 1 ||
      !near(left.face, right.face, 1) ||
      !near(left.hi, a, 125) ||
      !near(right.lo, b, 125) ||
      left.lo > lo + 25.4 ||
      opposite[0].lo > lo + 25.4 ||
      opposite[0].hi < hi - 125 ||
      left.hi >= right.lo ||
      // Reject a divider or a diagonal crossing the open throat.
      model.walls.some((w) => {
        if (w.levelId !== z.levelId || w === left.w || w === right.w)
          return false;
        const throat = z.center[k] + (dir * z[short]) / 2;
        const reach = w.thickness / 2;
        return (
          Math.min(w.start[k], w.end[k]) <
            Math.max(throat, throat + gap) + reach &&
          Math.max(w.start[k], w.end[k]) >
            Math.min(throat, throat + gap) - reach &&
          Math.min(w.start[o], w.end[o]) < Math.min(b, right.lo) - reach &&
          Math.max(w.start[o], w.end[o]) > Math.max(a, left.hi) + reach
        );
      })
    )
      continue;
    const first = structuredClone(z),
      last = structuredClone(z),
      passage = structuredClone(cross);
    first[long] = a - lo;
    first.center[o] = (lo + a) / 2;
    last[long] = hi - b;
    last.center[o] = (b + hi) / 2;
    last.id = z.id + "-return";
    if (last.id.length > 160 || rooms.some((r) => r.id === last.id)) continue;
    first.label = z.label.slice(0, 219) + " — first bay";
    last.label = z.label.slice(0, 219) + " — return bay";
    passage[short] += gap + z[short];
    passage.center[k] -= (dir * (gap + z[short])) / 2;
    const parts = [first, passage, last];
    const level = model.levels.find((l) => l.id === z.levelId);
    if (
      !level ||
      parts.some(
        (r) =>
          r[short] > 100000 ||
          !zoneFitsFloor(r, level) ||
          rooms.some(
            (q) =>
              q.levelId === r.levelId &&
              !siblings.includes(q) &&
              zonesOverlap(r, q),
          ),
      )
    )
      continue;
    rooms[rooms.indexOf(z)] = first;
    rooms[rooms.indexOf(cross)] = passage;
    rooms.push(last);
    model.issues.push({
      id: "tee-" + z.id,
      elementId: z.id,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        "Split the long bay at the measured cross-passage. Check each wall end and the open junction before accepting any trusses.",
    });
  }
}

// Keep a printed cross-passage intact at an open junction. Trim only a
// duplicated end strip fully covered by that passage, or a sub-inch
// overlap where trimming improves a printed width. No new wall is implied.
function trimDuplicatedEnds(model: BuildingModel) {
  const rooms = model.trussZones ?? [];
  const eligible = (z: Zone) =>
    z.rotation === 0 &&
    z.inferred &&
    !z.confirmed &&
    !z.members &&
    !z.heightReview &&
    !z.partialEnd;
  const size = (k: Axis) => (k === 0 ? "width" : "depth");
  for (const [i, z] of rooms.entries()) {
    if (!eligible(z)) continue;
    const adjacent = rooms.filter(
      (q) => q !== z && q.levelId === z.levelId && zonesOverlap(z, q),
    );
    if (adjacent.length !== 1) continue;
    const q = adjacent[0];
    if (!eligible(q) || q.roomId === z.roomId) continue;
    const choices: Zone[] = [];
    for (const k of [0, 1] as const) {
      const o = opp(k),
        prop = size(k);
      const dir = Math.sign(q.center[k] - z.center[k]);
      const cut = (q[prop] + z[prop]) / 2 - Math.abs(q.center[k] - z.center[k]);
      if (
        !dir ||
        cut <= 0 ||
        cut > q[prop] + 0.001 ||
        cut > z[prop] * 0.25 ||
        z[prop] - cut < 150
      )
        continue;
      const fixed = q.printedClearMm?.[prop],
        target = z.printedClearMm?.[prop];
      if (!fixed || z.scaledClearMm?.[prop]) continue;
      if (target) {
        if (
          cut > 25.4 ||
          Math.abs(q[prop] - fixed) > 25.4 ||
          Math.abs(z[prop] - target) <= Math.abs(z[prop] - cut - target)
        )
          continue;
      } else {
        if (
          Math.abs(q[prop] - fixed) > 152.4 ||
          Math.abs(q[prop] - cut) > 1 ||
          Math.abs(z.center[o] - q.center[o]) + z[size(o)] / 2 >
            q[size(o)] / 2 + 0.01
        )
          continue;
      }
      const next: Zone = { ...z, center: [...z.center], [prop]: z[prop] - cut };
      next.center[k] -= (dir * cut) / 2;
      if (!zonesOverlap(q, next)) choices.push(next);
    }
    if (choices.length !== 1) continue;
    rooms[i] = choices[0];
    model.issues.push({
      id: "junction-" + z.id,
      elementId: z.id,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        "Removed duplicate area where two room outlines meet. Check the open junction against the drawing before confirming.",
    });
  }
}

// Two stepped outlines can overlap when the extraction puts the jog on
// different sides of a wall. Locate each bend from two joined strokes.
// Change the outlines only. Wall geometry still requires separate review.
function pairedSteps(model: BuildingModel, byLevel: Map<string, Stroke[]>) {
  const rooms = model.trussZones ?? [];
  const editable = (z: Zone) =>
    z.inferred &&
    !z.confirmed &&
    !z.heightReview &&
    !z.members &&
    !z.spanAxis &&
    z.rotation === 0 &&
    !z.partialEnd;
  const field = (k: Axis) => (k === 0 ? "width" : "depth");
  const edge = (z: Zone, k: Axis, s: number) =>
    z.center[k] + (s * z[field(k)]) / 2;
  const sibling = (z: Zone) => {
    const rest = rooms.filter(
      (q) => q.levelId === z.levelId && q !== z && q.roomId === z.roomId,
    );
    return rest.length === 1 && editable(rest[0]) ? rest[0] : undefined;
  };
  for (const [i, a] of rooms.entries()) {
    const ink = byLevel.get(a.levelId);
    if (!ink?.length || !editable(a)) continue;
    const b = rooms
      .slice(i + 1)
      .find(
        (q) =>
          q.levelId === a.levelId &&
          q.roomId !== a.roomId &&
          editable(q) &&
          zonesOverlap(q, a),
      );
    const floor = model.levels.find((l) => l.id === a.levelId);
    if (!b || !floor) continue;
    const u = sibling(a),
      v = sibling(b);
    if (!u || !v) continue;
    const originals = [a, u, b, v];
    const options: Zone[][] = [];
    for (const k of [0, 1] as const) {
      const o = opp(k),
        side = Math.sign(b.center[k] - a.center[k]),
        dir = Math.sign(b.center[o] - a.center[o]);
      if (
        !side ||
        !dir ||
        !near(edge(a, k, side), edge(u, k, -side), 1) ||
        !near(edge(b, k, -side), edge(v, k, side), 1)
      )
        continue;
      const overlap = side * (edge(a, k, side) - edge(b, k, -side));
      if (overlap <= 0 || overlap > 200) continue;
      const bends = (z: Zone, t: Zone, s: number, f: number) =>
        ink.filter(
          (r) =>
            r.axis === o &&
            r.hi - r.lo >= 200 &&
            near(r.at, edge(z, k, s), 406.4) &&
            near(f > 0 ? r.lo : r.hi, edge(t, o, f), 152.4) &&
            near(f > 0 ? r.hi : r.lo, edge(z, o, f), 152.4) &&
            ink.some(
              (h) =>
                h.axis === k &&
                near(h.at, f > 0 ? r.hi : r.lo, 5) &&
                near(s > 0 ? h.hi : h.lo, r.at, 5) &&
                h.hi - h.lo > 400,
            ),
        );
      const left = bends(a, u, side, dir),
        right = bends(b, v, -side, -dir);
      if (left.length !== 1 || right.length !== 1) continue;
      const gap = side * (right[0].at - left[0].at);
      if (gap < 85 || gap > 255) continue;
      const moved = structuredClone(originals);
      for (const [j, r] of [left[0], right[0]].entries()) {
        const z = moved[j * 2],
          t = moved[j * 2 + 1],
          s = j ? -side : side;
        const delta = r.at - edge(z, k, s);
        z.center[k] += delta / 2;
        z[field(k)] += s * delta;
        t.center[k] += delta / 2;
        t[field(k)] -= s * delta;
        // Only snap a measured outer boundary to a unique full wall.
        if (z.printedClearMm?.[field(k)]) {
          const walls = sides(model, z, k, 100)[s > 0 ? 0 : 1].filter(
            (w) => w.lo <= edge(z, o, -1) && w.hi >= edge(z, o, 1),
          );
          if (walls.length === 1) {
            const change = walls[0].face - edge(z, k, -s);
            z.center[k] += change / 2;
            z[field(k)] -= s * change;
          }
        }
      }
      if (
        moved.every(
          (z) =>
            z.width >= 100 &&
            z.depth >= 100 &&
            zoneFitsFloor(z, floor) &&
            !roomDimensionConflict(model, z) &&
            !moved.some((q) => q !== z && zonesOverlap(z, q)) &&
            !rooms.some(
              (q) =>
                q.levelId === z.levelId &&
                !originals.includes(q) &&
                zonesOverlap(z, q),
            ),
        )
      )
        options.push(moved);
    }
    if (options.length !== 1) continue;
    for (const [j, z] of originals.entries()) Object.assign(z, options[0][j]);
    model.issues.push({
      id: "steps-" + a.id,
      elementId: a.id,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        "Matched the overlapping room steps to paired drawing lines. Check the wall return between " +
        a.label +
        " and " +
        b.label +
        " before confirming.",
    });
  }
}

// Align a measured room to existing faces independently of extraction order.
// At an open end use the dimension-line terminus, never that end as support.
export function stabilizeDraft(
  model: BuildingModel,
  bounds: Map<string, Measure[]>,
  scaled: Map<string, Measure[]>,
  original?: BuildingModel,
  byLevel = new Map<string, Stroke[]>(),
) {
  alignSteps(model);
  const rooms = model.trussZones ?? [];
  // For a measured recess, one edge can be an open seam. Where the
  // other edge has a continuous wall, trim the excess to its printed
  // extent before fitting the room on the far side. Never add a support.
  for (const [i, z] of rooms.entries()) {
    if (
      !z.inferred ||
      z.confirmed ||
      z.members ||
      z.heightReview ||
      z.rotation !== 0 ||
      !rooms.some(
        (r) => r !== z && r.levelId === z.levelId && r.roomId === z.roomId,
      )
    )
      continue;
    for (const d of bounds.get(z.id) ?? []) {
      const k = d.axis,
        o = opp(k),
        key = k === 0 ? "width" : "depth",
        half = (o === 0 ? z.width : z.depth) / 2;
      if (d.arrows || d.mm >= z[key] - 25.4 || z[key] - d.mm > 240) continue;
      const ends = sides(model, z, k, 240);
      const index = ends[0].length === 0 ? 1 : 0;
      if (ends[opp(index)].length || ends[index].length !== 1) continue;
      const s = ends[index][0],
        sign = index ? 1 : -1;
      if (
        s.lo > z.center[o] - half ||
        s.hi < z.center[o] + half ||
        !near(s.face, index ? d.hi : d.lo, 50.8)
      )
        continue;
      const next = structuredClone(z);
      next[key] = d.mm;
      next.center[k] = s.face - (sign * d.mm) / 2;
      if (
        Math.abs(next.center[k] - z.center[k]) > (z[key] - d.mm) / 2 ||
        rooms.some(
          (r) => r !== z && r.levelId === z.levelId && zonesOverlap(r, next),
        )
      )
        continue;
      next.evidence.push({
        ...d.ref,
        note:
          d.ref.note +
          " Recess trimmed to the continuous wall face. Check the open seam.",
      });
      rooms[i] = next;
      break;
    }
  }
  for (const [i, z] of rooms.entries()) {
    // Recover the original four-sided enclosure before following a moved
    // wall. Recheck the complete loop, floor and neighbors after the move.
    const start =
      original &&
      recoverEnclosedRoom({ ...original, trussZones: rooms }, z, "outline");
    const fit =
      (start && recoverEnclosedRoom(model, start, "outline")) ??
      recoverEnclosedRoom(model, z, true) ??
      alignUnmeasured(model, z);
    if (fit) rooms[i] = fit;
  }
  for (const [i, z] of rooms.entries()) {
    const dims = bounds.get(z.id);
    if (!dims || z.confirmed || !z.inferred || z.members || z.rotation !== 0)
      continue;
    const next = { ...z, center: [...z.center] as [number, number] };
    for (const d of dims) {
      const k = d.axis,
        prop = k === 0 ? "width" : "depth";
      const [lo, hi] = sides(model, z, k);
      const pick = (g: Side[], edge: number) => {
        if (!g.length) return edge;
        const face = g[0].face;
        if (
          g.length === 2 &&
          g.some((s) => s.w.role === "exterior") &&
          near(g[0].face, g[1].face, 1) &&
          near(face, edge, 6) &&
          near(Math.max(g[0].lo, g[1].lo), Math.min(g[0].hi, g[1].hi), 0.1)
        )
          return (g[0].face + g[1].face) / 2;
        return g.every((s) => near(s.face, face, 0.1)) && near(face, edge, 130)
          ? face
          : NaN;
      };
      const low = pick(lo, d.lo),
        high = pick(hi, d.hi);
      if (
        !near(high - low, d.mm, 25.4) ||
        Math.abs(next[prop] - (high - low)) > 180 ||
        !near(next.center[k], (low + high) / 2, 130)
      )
        continue;
      next.center[k] = (low + high) / 2;
      next[prop] = high - low;
    }
    const l = model.levels.find((l) => l.id === z.levelId);
    if (!l || !zoneFitsFloor(next, l)) continue;
    const neighbors = rooms.filter(
      (o) => o !== z && o.levelId === z.levelId && zonesOverlap(o, next),
    );
    if (neighbors.length) {
      if (
        neighbors.length !== 1 ||
        dims.length !== 2 ||
        dims.some(
          (d) => !near(d.mm, d.axis === 0 ? next.width : next.depth, 25.4),
        )
      )
        continue;
      const other = neighbors[0],
        trimmed = trimAcrossFace(model, next, other);
      if (!trimmed || !zoneFitsFloor(trimmed, l)) continue;
      rooms[rooms.indexOf(other)] = trimmed;
      model.issues.push({
        id: "trim-" + other.id,
        elementId: other.id,
        severity: "warning",
        resolved: false,
        resolution: "",
        message:
          "Trimmed an overlapping trace to the opposite wall face. Verify this room boundary against the plan.",
      });
    }
    rooms[i] = next;
  }
  // Keep a single closed room tied to its wall loop even when the printed
  // clear sizes disagree with those walls. Preserve both observations, and
  // report that conflict explicitly. The truss fit still checks both axes.
  for (const [i, z] of rooms.entries()) {
    if (
      !z.printedClearMm ||
      rooms.some(
        (r) => r !== z && r.roomId === z.roomId && r.levelId === z.levelId,
      )
    )
      continue;
    const envelope = recoverEnclosedRoom(model, z, "outline");
    if (!envelope) continue;
    const fit = envelope;
    const conflict = roomDimensionConflict(model, fit);
    if (conflict) {
      if (
        Math.abs(fit.width - z.width) > 203.2 ||
        Math.abs(fit.depth - z.depth) > 203.2
      )
        continue;
      model.issues.push({
        id: "faces-" + z.id,
        elementId: z.id,
        severity: "warning",
        resolved: false,
        resolution: "",
        message: "Outline follows four modeled walls. " + conflict,
      });
    }
    rooms[i] = fit;
  }
  for (const z of rooms) {
    for (const m of scaled.get(z.id) ?? []) {
      if (m.partial) z.partialEnd = true;
      if (!m.chain && !m.partial) alignRecessSeam(model, z, m);
      const key = m.axis === 0 ? "width" : "depth";
      if (z.printedClearMm?.[key]) continue;
      z.scaledClearMm = { ...z.scaledClearMm, [key]: m.mm };
      z.evidence.push(m.ref);
    }
    if (z.scaledClearMm) {
      const conflict = roomDimensionConflict(model, z);
      if (conflict && !model.issues.some((i) => i.id === "faces-" + z.id))
        model.issues.push({
          id: "faces-" + z.id,
          elementId: z.id,
          severity: "warning",
          resolved: false,
          resolution: "",
          message: conflict,
        });
    }
  }
  alignJunctions(model);
  trimDuplicatedEnds(model);
  pairedSteps(model, byLevel);
  return model;
}

export function checkSpanReturns(
  model: BuildingModel,
  plan: ReturnType<typeof reconcilePlan>,
) {
  for (const z of model.trussZones ?? []) {
    if (
      !z.inferred ||
      z.rotation ||
      z.confirmed ||
      z.heightReview ||
      z.members ||
      z.partialEnd ||
      z.coverageBand === "remainder"
    )
      continue;
    const k =
      z.spanAxis === "width" || (z.spanAxis !== "depth" && z.width <= z.depth)
        ? 0
        : 1;
    const o = opp(k),
      half = (k ? z.depth : z.width) / 2,
      cross = (k ? z.width : z.depth) / 2;
    const ink = plan.byLevel.get(z.levelId) ?? [];
    const dim = plan.dimensions
      .get(z.levelId)
      ?.find(
        (d) =>
          d.axis === k &&
          interiorReturn(
            z.center[k] - half,
            z.center[k] + half,
            z.center[o] - cross,
            z.center[o] + cross,
            d,
            ink,
          ),
      );
    if (!dim) continue;
    z.partialEnd = true;
    z.evidence.push({
      ...dim.ref,
      note:
        dim.ref.note +
        " This dimension stops at an interior return before the modeled wall. Check the complete span.",
    });
  }
  return model;
}
