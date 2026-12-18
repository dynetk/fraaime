import { z } from "zod";
import { ScheduleEntry, type BuildingModel } from "./model";

type Observation = NonNullable<BuildingModel["unresolvedObservations"]>[number];
const name = z.string().trim().min(1).max(160);
const base = z.object({ tag: name, kind: z.enum(["door", "window"]) });
const source = z.object({
  page: z.number().int().positive(),
  note: z.string(),
  region: z.array(z.number().min(0).max(1)).length(4).nullish(),
});
const value = z.number().positive().max(50000);
const dim = z.object({
  valueMm: value,
  estimated: z.literal(false),
  evidence: z.array(source),
});
const detail = base.extend({
  wallId: name,
  replacesOpeningId: name.nullish(),
  operation: z.string(),
  width: dim,
  height: dim,
  sill: z.object({
    valueMm: z.number().nonnegative().nullable(),
    estimated: z.boolean(),
  }),
  dimensionBasis: z.enum(["unit", "rough-opening", "unknown"]).optional(),
});
const readings = z.object({
  readings: z.array(z.object({ valueMm: value, evidence: z.array(source) })),
});
const shell = base.extend({
  levelId: name,
  ring: z.number().int().nonnegative(),
  wallIndex: z.number().int().nonnegative(),
  offsetFraction: z.number().min(0).max(1),
  width: readings,
  height: readings,
});
export const matches = (
  a: { kind: string; tag: string },
  b: { kind: string; tag: string },
) =>
  a.kind === b.kind &&
  a.tag.trim().toUpperCase() === b.tag.trim().toUpperCase();
type Candidate = {
  source: Observation;
  data: z.infer<typeof detail>;
  prior?: Observation;
  fraction?: number;
  restored?: z.infer<typeof ScheduleEntry>;
};

// Recover only an exact retry of the same absent, singly identified opening.
// The printed size must be cited independently by both passes on the same sheet.
export function placementSources(model: BuildingModel) {
  const observations = (model.unresolvedObservations ?? []).filter(
    (o) => o.kind === "opening",
  );
  const parsed = observations.map((o) => {
    try {
      return { o, raw: JSON.parse(o.raw) as unknown };
    } catch {
      return { o, raw: null };
    }
  });
  const duplicateIds = new Set<string>();
  const ids = new Set<string>();
  for (const o of observations) {
    if (ids.has(o.id)) duplicateIds.add(o.id);
    ids.add(o.id);
  }
  const tags = parsed.map((p) => ({ ...p, tag: base.safeParse(p.raw).data }));
  const candidates: Candidate[] = [];
  const restored: z.infer<typeof ScheduleEntry>[] = [];
  for (const { o, raw } of parsed) {
    const result = detail.safeParse(raw);
    if (!result.success || duplicateIds.has(o.id)) continue;
    const d = result.data;
    if (model.openings.some((a) => matches(a, d)) || !o.evidence.length)
      continue;
    const same = tags.filter((p) => p.tag && matches(d, p.tag));
    if (!d.replacesOpeningId) {
      if (same.length === 1) candidates.push({ source: o, data: d });
      continue;
    }
    const original = same.filter(
      (p) => p.o !== o && p.o.id === d.replacesOpeningId,
    );
    if (same.length !== 2 || original.length !== 1) continue;
    const prior = original[0].o;
    if (duplicateIds.has(prior.id)) continue;
    const s = shell.safeParse(original[0].raw);
    if (
      !s.success ||
      d.wallId !==
        s.data.levelId + "-r" + s.data.ring + "-w" + s.data.wallIndex ||
      !prior.evidence.length ||
      !prior.evidence[0].planId ||
      [...o.evidence, ...prior.evidence].some(
        (e) => e.planId !== prior.evidence[0].planId,
      )
    )
      continue;
    const candidate: Candidate = {
      source: o,
      data: d,
      prior,
      fraction: s.data.offsetFraction,
    };
    candidates.push(candidate);
    if (model.scheduleEntries?.some((a) => matches(a, d))) continue;
    const schedule = d.width.evidence.filter(
      (e) =>
        /\bschedule(?:d)?\b/i.test(e.note) &&
        !/\b(?:unknown size|unverified size|possibly|missing|estimate)\b/i.test(
          e.note,
        ) &&
        prior.evidence.some((a) => a.page === e.page) &&
        (["width", "height"] as const).every(
          (axis) =>
            d[axis].evidence.some((a) => a.page === e.page) &&
            s.data[axis].readings.some(
              (r) =>
                Math.abs(r.valueMm - d[axis].valueMm) < 0.1 &&
                r.evidence.some((a) => a.page === e.page),
            ),
        ),
    );
    if (new Set(schedule.map((e) => e.page)).size !== 1) continue;
    const row = ScheduleEntry.safeParse({
      id: "recovered-" + prior.id,
      label: o.label,
      tag: d.tag,
      kind: d.kind,
      operation: d.operation,
      width: d.width.valueMm,
      height: d.height.valueMm,
      sill: null,
      inferred: true,
      quantity: 1,
      tagRole: "instance",
      evidence: prior.evidence.filter((e) => e.page === schedule[0].page),
    });
    if (
      row.success &&
      ![...(model.scheduleEntries ?? []), ...restored].some(
        (a) => a.id === row.data.id,
      )
    ) {
      candidate.restored = row.data;
      restored.push(row.data);
    }
  }
  return { candidates, restored };
}
