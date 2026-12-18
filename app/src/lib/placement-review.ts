import {
  ModelSchema,
  length,
  minimumWallTop,
  validateModel,
  type BuildingModel,
} from "./model";
import { scheduleCoverage } from "./schedule-coverage";
import { matches } from "./placement-sources";
type Observation = NonNullable<BuildingModel["unresolvedObservations"]>[number];
type OpeningData = BuildingModel["openings"][number];
type Coverage = ReturnType<typeof scheduleCoverage>;
export function placementPreviews(model: BuildingModel, coverage: Coverage) {
  const results: {
    opening: OpeningData;
    wall: BuildingModel["walls"][number];
    sources: Observation[];
    restored?: Coverage["rows"][number];
    estimatedSill: boolean;
  }[] = [];
  for (const { source, data: d, prior, fraction, restored } of coverage
    .placements.candidates) {
    const rows = coverage.rows.filter((r) => matches(r, d));
    const row = rows[0],
      wall = model.walls.find((w) => w.id === d.wallId);
    if (
      source.evidence.some(
        (e) => !e.planId || e.planId !== source.evidence[0].planId,
      ) ||
      model.openings.some((o) => o.id === source.id) ||
      rows.length !== 1 ||
      row.tagRole !== "instance" ||
      row.quantity !== 1 ||
      !row.width ||
      !row.height ||
      !row.evidence.length ||
      !coverage.gaps.some((g) => matches(g, d) && g.missing === 1) ||
      !wall ||
      model.framingAssemblies?.some((a) => a.wallId === wall.id) ||
      !model.levels.some((l) => l.id === wall.levelId) ||
      Math.abs(row.width - d.width.valueMm) > 1 ||
      Math.abs(row.height - d.height.valueMm) > 1 ||
      !row.evidence.some(
        (e) =>
          e.planId &&
          source.evidence.some((a) => a.planId === e.planId) &&
          d.width.evidence.some((a) => a.page === e.page) &&
          d.height.evidence.some((a) => a.page === e.page),
      )
    )
      continue;
    const sill = row.sill ?? d.sill.valueMm;
    if (
      sill === null ||
      (d.sill.estimated && row.sill === null && sill !== 0) ||
      (d.sill.valueMm !== null && Math.abs(sill - d.sill.valueMm) > 1)
    )
      continue;
    const neighbors = model.openings
      .filter(
        (o) =>
          o.wallId === wall.id &&
          o.sill < sill + row.height! &&
          o.sill + o.height > sill,
      )
      .sort((a, b) => a.offset - b.offset);
    const gaps: number[][] = [];
    let edge = 0;
    for (const o of neighbors) {
      if (o.offset - edge >= row.width) gaps.push([edge, o.offset]);
      edge = Math.max(edge, o.offset + o.width);
    }
    const span = length(wall);
    if (span - edge >= row.width) gaps.push([edge, span]);
    if (gaps.length !== 1) continue;
    const [a, b] = gaps[0];
    // With no reference jambs, a long wall alone cannot locate an opening.
    if (!neighbors.length && fraction === undefined) continue;
    const offset = neighbors.length
      ? (a + b - row.width) / 2
      : fraction! * span;
    if (
      offset < a ||
      offset + row.width > b ||
      minimumWallTop(wall, offset, offset + row.width) < sill + row.height
    )
      continue;
    const sources = prior ? [source, prior] : [source];
    const references = [...d.width.evidence, ...d.height.evidence].map((e) => ({
      planId: source.evidence[0].planId,
      page: e.page,
      region: e.region ?? null,
      note: e.note,
      sheet:
        [...source.evidence, ...row.evidence, ...(prior?.evidence ?? [])].find(
          (s) => s.page === e.page,
        )?.sheet ?? "",
    }));
    const opening: OpeningData = {
      id: source.id,
      label: source.label,
      kind: row.kind,
      tag: row.tag,
      levelId: wall.levelId,
      wallId: wall.id,
      width: row.width,
      height: row.height,
      offset,
      sill,
      inferred: true,
      operation: d.operation,
      dimensionBasis: d.dimensionBasis ?? "unknown",
      evidence: [
        ...sources.flatMap((s) => s.evidence),
        ...row.evidence,
        ...references,
      ],
    };
    if (
      validateModel({ ...model, openings: [...model.openings, opening] }).some(
        (i) =>
          i.severity === "error" &&
          [opening.id, wall.id, wall.levelId].includes(i.elementId ?? ""),
      )
    )
      continue;
    results.push({
      opening,
      wall,
      sources,
      restored,
      estimatedSill: row.sill === null && d.sill.estimated,
    });
  }
  return results;
}

export function applyPlacement(
  model: BuildingModel,
  preview: ReturnType<typeof placementPreviews>[number],
  note: string,
) {
  if (!note.trim())
    throw Error("Record how the size, position and sill were verified.");
  const current = placementPreviews(model, scheduleCoverage(model)).find(
    (p) => JSON.stringify(p.opening) === JSON.stringify(preview.opening),
  );
  if (!current) throw Error("The proposed placement changed. Check it again.");
  const { opening, sources, restored } = current;
  const ids = new Set(sources.map((s) => s.id));

  const next = structuredClone(model);
  next.openings.push({
    ...opening,
    inferred: false,
    evidence: [
      ...opening.evidence,
      {
        ...opening.evidence[0],
        note: "Estimator verification · " + note.trim(),
      },
    ],
  });
  if (restored) (next.scheduleEntries ??= []).push(restored);
  next.unresolvedObservations = next.unresolvedObservations?.filter(
    (o) => o.kind !== "opening" || !ids.has(o.id),
  );
  for (const i of next.issues) {
    if (
      !i.resolved &&
      sources.some(
        (o) =>
          i.message === (o.label || o.id) + ": " + o.reason &&
          (i.elementId === o.id || i.id === "shell-" + o.id),
      )
    ) {
      i.resolved = true;
      i.resolution = note.trim();
    }
  }
  if (
    validateModel(next).some(
      (i) =>
        i.severity === "error" &&
        [opening.id, opening.wallId, opening.levelId].includes(i.elementId),
    )
  )
    throw Error("Placement no longer fits the wall.");
  return ModelSchema.parse(next);
}

// A tag suggestion needs two independent assignments and a unique scheduled
// width. Retain the contradictory elevation and require an estimator decision.
export function tagSuggestions(
  model: BuildingModel,
  coverage: Coverage,
  notes: string[],
) {
  const suggestions = [];
  for (const text of notes) {
    const pair =
      /tagged ([\w.-]+) on plan and ([\w.-]+) on elevation\b.*?elevation width reads ([\d.]+) mm/i.exec(
        text,
      );
    if (!pair || !Number.isFinite(Number(pair[3]))) continue;
    const [, tag, other, mm] = pair;
    const [a, b] = [tag, other].map((t) => {
      const placed = model.openings.filter(
        (o) => o.tag === t && o.kind === "window",
      );
      const rows = coverage.rows.filter(
        (r) => r.tag === t && r.kind === "window",
      );
      if (
        placed.length !== 1 ||
        rows.length !== 1 ||
        !rows[0].width ||
        !rows[0].evidence.length ||
        coverage.scopes.get(rows[0].id) !== "wall" ||
        Math.abs(placed[0].width - rows[0].width) > 1
      )
        return;
      return placed[0];
    });
    if (
      a &&
      b &&
      a.wallId &&
      b.wallId &&
      a.wallId !== b.wallId &&
      Math.abs(a.width - Number(mm)) <= 1 &&
      Math.abs(b.width - Number(mm)) > 1
    )
      suggestions.push({ opening: a, other });
  }
  return suggestions;
}
