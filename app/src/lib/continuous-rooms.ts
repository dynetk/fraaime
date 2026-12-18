import type { BuildingModel } from "./model";
import { roomDimensionConflict } from "./room-measurements";
import {
  TRUSS_WIDTH,
  trussPositions,
  fitZoneToWallFaces,
  modelTrusses,
  zonesOverlap,
  zoneFitsFloor,
  type Zone,
} from "./trusses";

type Axis = 0 | 1;
const field = (k: Axis) => (k === 0 ? "width" : "depth");
const edge = (z: Zone, k: Axis, sign: number) =>
  z.center[k] + (sign * z[field(k)]) / 2;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-5;
type Strip = { lo: number; hi: number; a: number; b: number; parts: Zone[] };

// Sweep through room jogs, joining only intervals sharing an exact edge.
// A gap, however small, is never presumed to be an opening.
function sweep(group: Zone[], axis: Axis, cuts: number[]) {
  const cross = axis === 0 ? 1 : 0;
  const strips: Strip[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const lo = cuts[i - 1],
      hi = cuts[i],
      mid = (lo + hi) / 2;
    if (near(lo, hi)) continue;
    const active = group
      .filter((z) => edge(z, cross, -1) < mid && edge(z, cross, 1) > mid)
      .sort((a, b) => a.center[axis] - b.center[axis]);
    for (const z of active) {
      const prev = strips.at(-1),
        a = edge(z, axis, -1),
        b = edge(z, axis, 1);
      if (prev && prev.lo === lo && near(prev.b, a)) {
        prev.b = b;
        prev.parts.push(z);
      } else strips.push({ lo, hi, a, b, parts: [z] });
    }
  }
  return strips;
}

function area(z: Zone) {
  return z.width * z.depth;
}

// Use the short axis of the whole space. Individual strips may be narrow
// because of a jog. Their shared edge must never become a bearing line.
function partition(group: Zone[], axis: Axis, cuts: number[]) {
  const cross = axis === 0 ? 1 : 0;
  const strips = sweep(group, axis, cuts);
  if (
    !strips.some((s) => s.parts.length > 1) ||
    strips.length > 24 ||
    strips.some((s) => s.hi - s.lo < 100 || s.b - s.a > 100000)
  )
    return;
  const zones: Zone[] = [];
  for (const { lo, hi, a, b, parts } of strips) {
    const first = parts[0],
      span = field(axis);
    const center: [number, number] = [0, 0];
    center[axis] = (a + b) / 2;
    center[cross] = (lo + hi) / 2;
    // Keep source observations on the inventory. A printed dimension can
    // follow a strip only if it still describes both of its endpoints.
    const printed: Zone["printedClearMm"] = {};
    for (const k of [axis, cross] as const) {
      const key = field(k),
        p = k === axis ? a : lo,
        q = k === axis ? b : hi;
      for (const z of parts) {
        const value = z.printedClearMm?.[key];
        if (!value || !near(edge(z, k, -1), p) || !near(edge(z, k, 1), q))
          continue;
        if (printed[key] && Math.abs(printed[key]! - value) > 1) return;
        printed[key] = value;
      }
    }
    const refs = parts.flatMap((p) => p.evidence);
    const note =
      "Continuous span through " +
      parts.length +
      " traced part(s). Check both wall faces and adjacent strips. Original dimensions remain in the room inventory.";
    const z: Zone = {
      ...first,
      id: group[0].id + "-strip-" + zones.length,
      label:
        first.label.split(" — ")[0].slice(0, 200) +
        " — Span " +
        (zones.length + 1),
      printedClearMm: printed,
      center,
      width: axis === 0 ? b - a : hi - lo,
      depth: axis === 1 ? b - a : hi - lo,
      spanAxis: span,
      evidence: refs.length ? [...refs, { ...refs[0], note }] : [],
    };
    if (z.id.length > 140) return;
    zones.push(z);
  }
  const sum = (zs: Zone[]) => zs.reduce((v, z) => v + area(z), 0);
  if (Math.abs(sum(group) - sum(zones)) > 1) return;
  return zones;
}

function supportedArea(
  m: BuildingModel,
  group: Zone[],
  others: Zone[],
  strict: boolean,
) {
  const proposed = { ...m, trussZones: [...others, ...group] };
  let total = 0;
  for (const z of group) {
    try {
      const fit = fitZoneToWallFaces(proposed, z);
      if (
        strict &&
        [-1, 1].some((sign) =>
          [0, 1].some(
            (k) =>
              Math.abs(edge(fit, k as Axis, sign) - edge(z, k as Axis, sign)) >
              152.4,
          ),
        )
      )
        return 0;
      if (
        modelTrusses({ ...m, trussZones: [{ ...fit, confirmed: true }] }).zones
          .length
      )
        total += area(z);
    } catch {
      /* Unresolved strips remain editable, without quantities. */
    }
  }
  return total;
}

/** New inference only. Keep the complete original footprint and never
 * replace a previously usable room with a smaller preview. */
export function reconcileContinuousRooms(model: BuildingModel) {
  splitSharedPassage(model);
  const groups = new Map<string, Zone[]>();
  for (const z of model.trussZones ?? []) {
    const key = JSON.stringify([z.levelId, z.roomId]);
    const group = groups.get(key) ?? [];
    group.push(z);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const base = group[0];
    if (base.id.length > 140 || model.issues.length >= 5000) continue;
    if (
      group.length < 2 ||
      group.length > 12 ||
      group.some(
        (z) =>
          z.rotation !== 0 ||
          !z.inferred ||
          z.partialEnd ||
          z.confirmed ||
          z.heightReview ||
          z.members ||
          z.spanAxis ||
          z.heightUnresolved ||
          z.scaledClearMm ||
          !z.evidence.length ||
          z.kind === "slab-on-grade" ||
          z.kind !== base.kind ||
          z.upperLevelId !== base.upperLevelId ||
          z.ceilingHeight !== base.ceilingHeight ||
          !!z.heightEstimated !== !!base.heightEstimated ||
          roomDimensionConflict(model, z),
      )
    )
      continue;
    const level = model.levels.find((l) => l.id === base.levelId);
    const others = model.trussZones!.filter((z) => !group.includes(z));
    if (
      !level ||
      group.some((z) =>
        model.trussZones!.some(
          (q) => q !== z && q.levelId === z.levelId && zonesOverlap(z, q),
        ),
      )
    )
      continue;
    const edges = ([0, 1] as const).map((k) =>
      [...new Set(group.flatMap((z) => [edge(z, k, -1), edge(z, k, 1)]))].sort(
        (a, b) => a - b,
      ),
    );
    const extent = (k: Axis) => edges[k].at(-1)! - edges[k][0];
    const axis = extent(0) <= extent(1) ? 0 : 1;
    const next = partition(group, axis, edges[1 - axis]);
    if (
      !next ||
      others.length + next.length > 500 ||
      next.some(
        (z) => !zoneFitsFloor(z, level) || others.some((q) => q.id === z.id),
      )
    )
      continue;
    if (
      supportedArea(model, group, others, false) > 0 ||
      !supportedArea(model, next, others, true)
    )
      continue;
    model.trussZones = model.trussZones!.flatMap((z) =>
      z === base ? next : group.includes(z) ? [] : [z],
    );
    for (const issue of model.issues)
      if (group.some((z) => z.id === issue.elementId))
        issue.elementId = base.levelId;
    model.issues.push({
      id: "span-" + base.id,
      elementId: base.levelId,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        base.label +
        " split into continuous spans. Check the room outline and each end against the drawing. Unfitted areas remain excluded.",
    });
  }
  for (const group of groups.values())
    if (group.every((z) => model.trussZones!.includes(z)))
      alignParallelStrips(model, group);
  recoverSupportedBands(model);
  flagOpenEnds(model);
  return model;
}

// Recover consecutive positions on the original 24-inch array. Never
// extrapolate a wall beyond its ends to pick up the last station.
function supportedBand(model: BuildingModel, z: Zone) {
  const axis: Axis = z.width <= z.depth ? 0 : 1,
    cross = axis === 0 ? 1 : 0;
  const size = field(cross),
    span = field(axis);
  const lo = edge(z, cross, -1),
    hi = edge(z, cross, 1);
  const hosts = model.walls.flatMap((w) => {
    if (w.levelId !== z.levelId || !near(w.start[axis], w.end[axis])) return [];
    const side = Math.sign(w.start[axis] - z.center[axis]);
    const face = w.start[axis] - (side * w.thickness) / 2;
    if (!side || Math.abs(face - edge(z, axis, side)) > 152.4) return [];
    return [
      {
        side,
        face,
        lo: Math.min(w.start[cross], w.end[cross]),
        hi: Math.max(w.start[cross], w.end[cross]),
      },
    ];
  });
  if (hosts.length < 2 || hosts.length > 16) return;
  const half = TRUSS_WIDTH / 2;
  const grid = trussPositions(z[size]).map((p) => z.center[cross] + p);
  const bands: Zone[] = [];
  for (const left of hosts.filter((h) => h.side < 0))
    for (const right of hosts.filter((h) => h.side > 0)) {
      const positions = grid.filter(
        (p) =>
          p - half >= Math.max(left.lo, right.lo) - 1e-5 &&
          p + half <= Math.min(left.hi, right.hi) + 1e-5,
      );
      if (positions.length < 2 || positions.length === grid.length) continue;
      const a = positions[0] - half,
        b = positions.at(-1)! + half;
      if ((a - lo > 1e-5 && a - lo < 100) || (hi - b > 1e-5 && hi - b < 100))
        continue;
      const width = b - a;
      const replay = trussPositions(width);
      if (
        replay.length !== positions.length ||
        replay.some((p, i) => !near(p + (a + b) / 2, positions[i]))
      )
        continue;
      const center: [number, number] = [...z.center];
      center[cross] = (a + b) / 2;
      const candidate: Zone = {
        ...z,
        center,
        [size]: width,
        spanAxis: span,
        printedClearMm: { ...z.printedClearMm, [size]: undefined },
      };
      try {
        const fit = fitZoneToWallFaces(model, candidate);
        if (
          !near(edge(fit, axis, -1), left.face) ||
          !near(edge(fit, axis, 1), right.face) ||
          fit[span] > z[size]
        )
          continue;
        if (
          modelTrusses({ ...model, trussZones: [{ ...fit, confirmed: true }] })
            .zones.length
        )
          bands.push(candidate);
      } catch {
        continue;
      }
    }
  // Multiple disjoint or competing support pairs require a reviewer.
  if (bands.length !== 1) return;
  const band = bands[0];
  const result: Zone[] = [];
  for (const [i, [a, b]] of [
    [lo, edge(band, cross, -1)],
    [edge(band, cross, -1), edge(band, cross, 1)],
    [edge(band, cross, 1), hi],
  ].entries()) {
    if (near(a, b)) continue;
    const center: [number, number] = [...z.center];
    center[cross] = (a + b) / 2;
    const id = i === 1 ? z.id : z.id + "-edge-" + i;
    if (
      id.length > 160 ||
      (i !== 1 && model.trussZones?.some((q) => q.id === id))
    )
      return;
    const title =
      i === 1
        ? "Partial coverage"
        : i === 0
          ? "First edge for review"
          : "Last edge for review";
    const note =
      title +
      ". Original array width " +
      (z[size] / 25.4).toFixed(2) +
      " in. Only consecutive positions on the original grid between modeled wall faces can count.";
    result.push({
      ...band,
      id,
      center,
      [size]: b - a,
      coverageBand: i === 1 ? "supported" : "remainder",
      label: z.label.slice(0, 200) + " — " + title,
      evidence: [...z.evidence, { ...z.evidence[0], note }],
    });
  }
  return result;
}

function recoverSupportedBands(model: BuildingModel) {
  const all = model.trussZones ?? [];
  for (const z of [...all]) {
    if (
      all.length > 498 ||
      z.id.length > 140 ||
      model.issues.length >= 5000 ||
      !z.inferred ||
      z.rotation !== 0 ||
      z.members ||
      z.confirmed ||
      z.partialEnd ||
      z.coverageBand ||
      z.heightReview ||
      z.heightUnresolved ||
      z.spanAxis ||
      z.scaledClearMm ||
      z.kind === "slab-on-grade" ||
      !z.evidence.length ||
      roomDimensionConflict(model, z)
    )
      continue;
    if (
      all.some((q) => q !== z && q.levelId === z.levelId && zonesOverlap(z, q))
    )
      continue;
    try {
      fitZoneToWallFaces(model, z);
      continue;
    } catch (e) {
      if (
        !(e instanceof Error) ||
        !e.message.startsWith("No continuous opposing")
      )
        continue;
    }
    const bands = supportedBand(model, z);
    if (!bands || !bands.every((b) => b.width >= 100 && b.depth >= 100))
      continue;
    // Keep existing IDs in their original order for the selector, evidence
    // links, and saved preview comparisons. Append uncovered edges last.
    all[all.indexOf(z)] = bands.find((b) => b.id === z.id)!;
    all.push(...bands.filter((b) => b.id !== z.id));
    model.issues.push({
      id: "band-" + z.id,
      elementId: z.id,
      severity: "warning",
      resolved: false,
      resolution: "",
      message:
        z.label +
        " has partial truss coverage. Review the uncovered edges and verify the span on the plan.",
    });
  }
}

// A modeled line near a join (for example a shower screen) can pass
// the wall-fit check and create a spurious tiny span. Check the original
// outline before fitting moves its endpoints away from the shared edge.
function flagOpenEnds(model: BuildingModel) {
  const zones = model.trussZones ?? [];
  for (const z of zones) {
    if (
      !z.inferred ||
      !z.roomId ||
      z.rotation ||
      z.confirmed ||
      z.members ||
      z.heightReview ||
      z.partialEnd ||
      z.coverageBand === "remainder" ||
      z.kind === "slab-on-grade"
    )
      continue;
    const axis =
      z.spanAxis === "width" || (z.spanAxis !== "depth" && z.width <= z.depth)
        ? 0
        : 1;
    const cross = axis === 0 ? 1 : 0;
    const touching = zones.some(
      (q) =>
        q !== z &&
        !q.rotation &&
        q.roomId === z.roomId &&
        q.levelId === z.levelId &&
        q.kind === z.kind &&
        q.upperLevelId === z.upperLevelId &&
        [-1, 1].some(
          (s) => Math.abs(edge(z, axis, s) - edge(q, axis, -s)) < 1,
        ) &&
        Math.min(edge(z, cross, 1), edge(q, cross, 1)) -
          Math.max(edge(z, cross, -1), edge(q, cross, -1)) >
          1,
    );
    if (!touching) continue;
    try {
      fitZoneToWallFaces(model, z);
      z.partialEnd = true;
    } catch {
      // Preserve the original fit error when the end is already blocked.
    }
  }
}

// A stepped room may already be divided into parallel strips. Its
// narrow return must span in the room's direction, not across the join.
function alignParallelStrips(model: BuildingModel, group: Zone[]) {
  const first = group[0];
  if (
    !first.roomId ||
    group.length < 2 ||
    group.length > 12 ||
    group.some(
      (z) =>
        !z.inferred ||
        z.confirmed ||
        z.heightReview ||
        z.heightUnresolved ||
        z.members ||
        z.rotation ||
        z.partialEnd ||
        z.coverageBand ||
        z.spanAxis ||
        z.kind === "slab-on-grade" ||
        z.kind !== first.kind ||
        z.upperLevelId !== first.upperLevelId ||
        !z.evidence.length ||
        z.ceilingHeight !== first.ceilingHeight ||
        !!z.heightEstimated !== !!first.heightEstimated ||
        model.trussZones!.some(
          (q) => q !== z && q.levelId === z.levelId && zonesOverlap(q, z),
        ),
    )
  )
    return;
  const extent = (k: Axis) =>
    Math.max(...group.map((z) => edge(z, k, 1))) -
    Math.min(...group.map((z) => edge(z, k, -1)));
  const short: Axis = extent(0) <= extent(1) ? 0 : 1;
  const axis: Axis = mainFieldAxis(group, short) ?? short,
    cross = axis === 0 ? 1 : 0;
  const ordered = [...group].sort((a, b) => a.center[cross] - b.center[cross]);
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1],
      b = ordered[i];
    if (
      !near(edge(a, cross, 1), edge(b, cross, -1)) ||
      Math.min(edge(a, axis, 1), edge(b, axis, 1)) -
        Math.max(edge(a, axis, -1), edge(b, axis, -1)) <
        TRUSS_WIDTH
    )
      return;
  }
  const updates: [Zone, Zone][] = [];
  for (const z of group) {
    if ((z.width <= z.depth ? 0 : 1) === axis) continue;
    try {
      // Leave successful fits and dimension conflicts for the normal reviewer.
      fitZoneToWallFaces(model, z);
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("No continuous opposing")
      )
        return;
    }
    if (axis !== short && z !== ordered[1]) continue;
    const candidate: Zone = { ...z, spanAxis: field(axis) };
    if (axis !== short) {
      try {
        const fit = fitZoneToWallFaces(model, candidate);
        if (
          fit[field(axis)] > extent(short) ||
          [-1, 1].some(
            (s) => Math.abs(edge(fit, axis, s) - edge(z, axis, s)) > 1,
          )
        )
          continue;
      } catch {
        continue;
      }
    }
    if (
      !supportedArea(
        model,
        [candidate],
        model.trussZones!.filter((q) => q !== z),
        true,
      )
    )
      continue;
    updates.push([z, candidate]);
  }
  for (const [z, next] of updates) {
    z.spanAxis = next.spanAxis;
    z.evidence.push({
      ...z.evidence[0],
      note: "Span follows the short direction of the full stepped room. Check the two opposing wall faces. The adjacent room strip provides no support.",
    });
  }
}

// A doorway return at each side can make the bounding box taller
// than the occupied field. Require adjacent strips across the full
// clear field between the two outer member centerlines. Do not use
// the outer box to lengthen a span beyond that field's width.
function mainFieldAxis(group: Zone[], short: Axis) {
  if (group.length !== 3) return;
  const axis = short === 0 ? 1 : 0;
  const [a, b, c] = [...group].sort(
    (p, q) => p.center[short] - q.center[short],
  );
  if (
    !near(edge(a, short, 1), edge(b, short, -1)) ||
    !near(edge(b, short, 1), edge(c, short, -1))
  )
    return;
  const extent = edge(c, short, 1) - edge(a, short, -1);
  if (
    b[field(axis)] >= extent ||
    a[field(axis)] <= extent ||
    c[field(axis)] <= extent
  )
    return;
  if (
    [a, c].some(
      (q) =>
        edge(q, axis, -1) > edge(b, axis, -1) + TRUSS_WIDTH / 2 ||
        edge(q, axis, 1) < edge(b, axis, 1) - TRUSS_WIDTH / 2,
    )
  )
    return;
  return axis;
}

// A single unmeasured outline can claim both ends of a passage already
// measured in neighboring rooms. Subtract only those two intersections,
// preserving the exact union. Neither new edge is a modeled support.
function splitSharedPassage(model: BuildingModel) {
  const all = model.trussZones ?? [];
  const eligible = (z: Zone) =>
    z.inferred &&
    !z.rotation &&
    !z.members &&
    !z.heightReview &&
    !z.confirmed &&
    !z.coverageBand &&
    !z.partialEnd &&
    !z.spanAxis &&
    !z.scaledClearMm &&
    z.kind !== "slab-on-grade" &&
    !!z.evidence.length;
  for (const z of [...all]) {
    if (
      !eligible(z) ||
      z.printedClearMm?.width ||
      z.printedClearMm?.depth ||
      all.length >= 500 ||
      model.issues.length >= 5000
    )
      continue;
    const others = all.filter(
      (q) => q !== z && q.levelId === z.levelId && zonesOverlap(z, q),
    );
    if (
      others.length !== 2 ||
      others.some(
        (q) =>
          !eligible(q) ||
          q.roomId === z.roomId ||
          q.kind !== z.kind ||
          q.upperLevelId !== z.upperLevelId ||
          roomDimensionConflict(model, q),
      )
    )
      continue;
    for (const axis of [0, 1] as const) {
      const cross = axis === 0 ? 1 : 0;
      const [a, b] = [...others].sort(
        (u, v) => u.center[axis] - v.center[axis],
      );
      if (
        !a.printedClearMm?.[field(axis)] ||
        !b.printedClearMm?.[field(axis)] ||
        edge(a, axis, -1) > edge(z, axis, -1) + 1e-5 ||
        edge(b, axis, 1) < edge(z, axis, 1) - 1e-5
      )
        continue;
      const lo = edge(a, axis, 1),
        hi = edge(b, axis, -1);
      if (hi - lo < 100) continue;
      const side = [-1, 1].find(
        (s) =>
          [a, b].every(
            (q) => s * (edge(q, cross, s) - edge(z, cross, s)) >= -1e-5,
          ) && near(edge(a, cross, -s), edge(b, cross, -s)),
      );
      if (!side) continue;
      const seam = edge(a, cross, -side);
      const p = edge(z, cross, side),
        r = edge(z, cross, -side);
      const id = z.id + "-passage";
      if (
        Math.min(Math.abs(p - seam), Math.abs(seam - r)) < 100 ||
        id.length > 160 ||
        all.some((q) => q.id === id)
      )
        continue;
      const note =
        "Two measured neighboring outlines meet this passage. Verify the open seams and full span. The split supplies no support.";
      const evidence = [...z.evidence, { ...z.evidence[0], note }];
      const main: Zone = {
        ...z,
        center: [...z.center],
        [field(cross)]: Math.abs(seam - r),
        evidence,
        partialEnd: true,
      };
      main.center[cross] = (seam + r) / 2;
      const link: Zone = {
        ...main,
        id,
        label: z.label.slice(0, 200) + " — Passage",
        center: [...z.center],
        [field(axis)]: hi - lo,
        [field(cross)]: Math.abs(p - seam),
      };
      link.center[axis] = (hi + lo) / 2;
      link.center[cross] = (seam + p) / 2;
      const level = model.levels.find((l) => l.id === z.levelId);
      if (
        !level ||
        [main, link].some(
          (q) =>
            !zoneFitsFloor(q, level) || others.some((u) => zonesOverlap(u, q)),
        )
      )
        continue;
      all[all.indexOf(z)] = main;
      all.push(link);
      model.issues.push({
        id: "passage-" + z.id,
        elementId: z.id,
        message: note,
        severity: "warning",
        resolved: false,
        resolution: "",
      });
      break;
    }
  }
}
