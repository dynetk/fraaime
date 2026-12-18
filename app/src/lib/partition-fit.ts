import {
  ModelSchema,
  validateModel,
  type BuildingModel,
  type WallData,
} from "./model";

// Dimensions are measured between inside faces. Move just one reviewed partition
// and extend its perpendicular returns to preserve existing T junctions.
export function adjustPartition(
  input: BuildingModel,
  wallId: string,
  axis: 0 | 1,
  delta: number,
  source: WallData["evidence"][number],
  basis?:
    | "paired-dimension-arrows"
    | "pdf-dimension"
    | "verified-endpoints"
    | "enclosed-end",
) {
  const model = ModelSchema.parse(input);
  const w = model.walls.find((w) => w.id === wallId);
  if (
    !w ||
    w.role !== "interior" ||
    !w.inferred ||
    Math.abs(w.start[axis] - w.end[axis]) > 0.1 ||
    !Number.isFinite(delta) ||
    Math.abs(delta) >
      (basis === "verified-endpoints"
        ? 180
        : basis === "paired-dimension-arrows"
          ? 152.4
          : 100) ||
    !source.note.trim()
  )
    throw Error(
      "Select a straight inferred partition and verify a shift within 100 mm.",
    );
  const other = 1 - axis,
    lo = Math.min(w.start[other], w.end[other]),
    hi = Math.max(w.start[other], w.end[other]);
  const canEdit = (id: string) =>
    !model.framingAssemblies?.some((a) => a.wallId === id);
  if (
    !canEdit(w.id) ||
    model.trussZones?.some(
      (z) =>
        z.levelId === w.levelId && (z.confirmed || z.members !== undefined),
    )
  )
    throw Error("Preserve existing member edits and reviewed trusses.");
  for (const v of model.walls) {
    if (v === w || v.levelId !== w.levelId) continue;
    const dest = w.start[axis] + delta;
    if (
      Math.abs(v.start[axis] - v.end[axis]) <= 0.1 &&
      Math.min(v.start[other], v.end[other]) < hi - 0.001 &&
      Math.max(v.start[other], v.end[other]) > lo + 0.001 &&
      (Math.abs(v.start[axis] - dest) < (v.thickness + w.thickness) / 2 ||
        (v.start[axis] - dest) * (v.start[axis] - w.start[axis]) < 0)
    )
      throw Error("The move would overlap or cross a parallel wall.");
    // If the selected wall terminates on a continuous host, stay on the host.
    if (
      Math.abs(v.start[other] - v.end[other]) <= 0.1 &&
      [lo, hi].some((x) => Math.abs(x - v.start[other]) < 0.1)
    ) {
      const min = Math.min(v.start[axis], v.end[axis]),
        max = Math.max(v.start[axis], v.end[axis]);
      if (
        min < w.start[axis] - 0.1 &&
        max > w.start[axis] + 0.1 &&
        (dest < min || dest > max)
      )
        throw Error("This change would detach a wall end.");
    }
    for (const k of ["start", "end"] as const) {
      const p = v[k],
        q = k === "start" ? v.end : v.start;
      if (
        Math.abs(p[axis] - w.start[axis]) > 0.1 ||
        p[other] < lo - 0.1 ||
        p[other] > hi + 0.1
      )
        continue;
      // Collinear segments may end independently on a continuous host.
      if (
        basis === "verified-endpoints" &&
        Math.abs(q[axis] - p[axis]) < 0.1 &&
        ((Math.abs(p[other] - lo) < 0.1 && q[other] < lo) ||
          (Math.abs(p[other] - hi) < 0.1 && q[other] > hi)) &&
        model.walls.some(
          (h) =>
            h.levelId === w.levelId &&
            Math.abs(h.start[other] - p[other]) < 0.1 &&
            Math.abs(h.end[other] - p[other]) < 0.1 &&
            Math.min(h.start[axis], h.end[axis]) < Math.min(dest, p[axis]) &&
            Math.max(h.start[axis], h.end[axis]) > Math.max(dest, p[axis]) &&
            !model.openings.some((o) => o.wallId === h.id),
        )
      )
        continue;
      // A short balancing adjustment can still land entirely on the
      // end face of a thicker perimeter return. Keep both exterior
      // segments fixed and require full containment, never a point touch.
      if (
        basis === "enclosed-end" &&
        (v.role === "exterior" || v.role === "courtyard") &&
        Math.abs(delta) <= 50.8 &&
        (Math.abs(p[other] - lo) < 0.1 || Math.abs(p[other] - hi) < 0.1) &&
        model.walls.some(
          (h) =>
            h.role === v.role &&
            h.levelId === w.levelId &&
            Math.abs(h.start[axis] - p[axis]) < 0.1 &&
            Math.abs(h.end[axis] - p[axis]) < 0.1 &&
            Math.abs(delta) + w.thickness / 2 <= h.thickness / 2 &&
            ((Math.abs(p[other] - lo) < 0.1 &&
              Math.abs(Math.max(h.start[other], h.end[other]) - lo) < 0.1) ||
              (Math.abs(p[other] - hi) < 0.1 &&
                Math.abs(Math.min(h.start[other], h.end[other]) - hi) < 0.1)) &&
            !model.openings.some(
              (op) =>
                op.wallId === h.id &&
                (Math.abs(h.start[other] - p[other]) < 0.1
                  ? op.offset
                  : Math.abs(h.start[other] - h.end[other]) -
                    op.offset -
                    op.width) < 1,
            ),
        )
      )
        continue;
      // At an exterior corner an interior partition can meet the same
      // exterior host farther in. Keep both exterior segments fixed and
      // require a perpendicular host covering the entire displacement.
      if (
        basis &&
        v.role === "exterior" &&
        model.walls.some(
          (h) =>
            h.role === "exterior" &&
            h.levelId === w.levelId &&
            Math.abs(h.start[other] - p[other]) < 0.1 &&
            Math.abs(h.end[other] - p[other]) < 0.1 &&
            Math.min(h.start[axis], h.end[axis]) <= Math.min(p[axis], dest) &&
            Math.max(h.start[axis], h.end[axis]) >= Math.max(p[axis], dest),
        ) &&
        (Math.abs(q[other] - p[other]) < 0.1 ||
          (Math.abs(q[axis] - p[axis]) < 0.1 &&
            (q[other] <= lo || q[other] >= hi) &&
            (Math.abs(p[other] - lo) < 0.1 || Math.abs(p[other] - hi) < 0.1)))
      )
        continue;
      if (
        Math.abs(q[other] - p[other]) > 0.1 ||
        v.role !== "interior" ||
        !v.inferred ||
        !canEdit(v.id) ||
        Math.abs(q[axis] - p[axis]) <= Math.abs(delta) + 10
      )
        throw Error("Review the connecting wall separately.");
      if (k === "start")
        for (const o of model.openings)
          if (o.wallId === v.id) {
            o.offset -= Math.sign(q[axis] - p[axis]) * delta;
            if (o.offset < 0)
              throw Error("This shift would cut through an opening.");
          }
      p[axis] += delta;
      v.evidence.push(source);
    }
  }
  w.start[axis] += delta;
  w.end[axis] += delta;
  w.evidence.push(source);
  const prior = validateModel(input).filter((i) => i.severity === "error");
  if (
    validateModel(model).some(
      (i) =>
        i.severity === "error" &&
        !prior.some(
          (j) => j.elementId === i.elementId && j.message === i.message,
        ),
    )
  )
    throw Error("The change would invalidate a wall or opening.");
  return ModelSchema.parse(model);
}

export function opposingPartitions(model: BuildingModel, w: WallData) {
  const axis =
    Math.abs(w.start[0] - w.end[0]) <= 0.1
      ? 0
      : Math.abs(w.start[1] - w.end[1]) <= 0.1
        ? 1
        : null;
  if (axis === null || w.role !== "interior" || !w.inferred) return [];
  const other = 1 - axis;
  return model.walls
    .flatMap((v) => {
      if (
        v.id === w.id ||
        v.levelId !== w.levelId ||
        Math.abs(v.start[axis] - v.end[axis]) > 0.1
      )
        return [];
      const overlap =
        Math.min(
          Math.max(w.start[other], w.end[other]),
          Math.max(v.start[other], v.end[other]),
        ) -
        Math.max(
          Math.min(w.start[other], w.end[other]),
          Math.min(v.start[other], v.end[other]),
        );
      const offset = w.start[axis] - v.start[axis];
      const clear = Math.abs(offset) - (v.thickness + w.thickness) / 2;
      if (overlap < 100 || clear < 100) return [];
      return [
        { anchor: v, axis: axis as 0 | 1, clear, sign: Math.sign(offset) },
      ];
    })
    .sort((a, b) => a.clear - b.clear);
}
