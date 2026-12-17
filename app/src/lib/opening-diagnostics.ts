import { length, type BuildingModel } from "./model";
import type { scheduleCoverage } from "./schedule-coverage";

/** Explain omissions against the current host without changing the model. */
export function openingDiagnostics(
  model: BuildingModel,
  coverage: ReturnType<typeof scheduleCoverage>,
) {
  const observations = new Map<
    string,
    { wallId: string; sill?: number; missingSill: boolean }[]
  >();
  for (const o of model.unresolvedObservations ?? []) {
    if (o.kind !== "opening") continue;
    try {
      const raw = JSON.parse(o.raw);
      if (typeof raw?.tag !== "string" || typeof raw.wallId !== "string")
        continue;
      const key = raw.kind + ":" + raw.tag.trim().toUpperCase();
      const list = observations.get(key) ?? [];
      list.push({
        wallId: raw.wallId,
        sill:
          typeof raw.sill?.valueMm === "number" ? raw.sill.valueMm : undefined,
        missingSill: raw.sill?.valueMm === null,
      });
      observations.set(key, list);
    } catch {
      continue;
    }
  }
  return coverage.gaps.map((g) => {
    const observationsForTag = observations.get(g.kind + ":" + g.tag);
    const candidate =
      observationsForTag?.length === 1 ? observationsForTag[0] : undefined;
    const wall = model.walls.find((w) => w.id === candidate?.wallId);
    const rows = model.scheduleEntries?.filter(
      (r) => r.kind === g.kind && r.tag.trim().toUpperCase() === g.tag,
    );
    const row = rows?.length === 1 ? rows[0] : undefined;
    const result = { ...g, wallId: wall?.id, width: row?.width };
    if (candidate?.missingSill && row?.sill == null)
      return { ...result, reason: "Sill height missing" };
    const sill = row?.sill ?? candidate?.sill;
    if (wall && row?.width && row.height && sill !== undefined) {
      const head = sill + row.height;
      const intervals = model.openings
        .filter(
          (o) =>
            o.wallId === wall.id &&
            o.sill < head - 1 &&
            o.sill + o.height > sill + 1,
        )
        .sort((a, b) => a.offset - b.offset);
      let edge = 0,
        free = 0;
      for (const o of intervals) {
        free = Math.max(free, o.offset - edge);
        edge = Math.max(edge, o.offset + o.width);
      }
      free = Math.max(free, length(wall) - edge);
      if (row.width > free + 1)
        return {
          ...result,
          reason: "Only " + Math.round(free) + " mm clear on proposed wall",
        };
    }
    return {
      ...result,
      reason: wall
        ? "Check position and host"
        : "Locate on plan and verify host",
    };
  });
}
