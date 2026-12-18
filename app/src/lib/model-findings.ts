import { scheduleChecks, scheduleCoverage } from "./schedule-coverage";
import { reviewRules } from "./review-tasks";
import { validateModel, type BuildingModel } from "./model";

type Finding = BuildingModel["issues"][number];
type Kind = NonNullable<Finding["finding"]>["kind"];
export type FindingGroup = {
  key: string;
  kind: Kind;
  title: string;
  issues: Finding[];
  levelId?: string;
};

// Legacy messages are classified narrowly. Unknown wording and all errors remain
// actionable; a low warning count is never treated as evidence of completeness.
function classification(i: Finding): {
  kind: Kind;
  code: string;
  title: string;
} {
  // Re-evaluate derived facts after edits, even on saved revisions.
  if (
    i.finding &&
    [
      "live-schedule",
      "non-wall-scope",
      "detailed-shell",
      "applied-wall-correction",
      "roof-coverage",
      "opening-stage",
      "replacement-log",
      "current-height",
      "current-room-review",
      "printed-dimension",
      "preserved-courtyard",
      "room-status",
    ].includes(i.finding.code)
  )
    return { kind: "action", code: i.id, title: i.message };
  if (
    i.finding?.kind === "superseded" &&
    ["validation", "opening-fit", "replaced-roof"].includes(i.finding.code)
  )
    return { ...i.finding, title: i.message };
  if (i.severity === "error")
    return { kind: "action", code: i.id, title: i.message };
  if (
    i.finding &&
    [
      "nominal-threshold",
      "modeled-thickness",
      "automatic-host-repair",
      "accepted-limitation",
    ].includes(i.finding.code)
  )
    return {
      ...i.finding,
      title:
        i.finding.code === "nominal-threshold"
          ? "Floor-level openings use a nominal zero threshold; local finish offsets are unverified."
          : i.finding.code === "modeled-thickness"
            ? "Wall thickness uses the modeled assembly size, not a verified stud size."
            : i.message,
    };
  if (
    i.message.startsWith(
      "Earlier shell-stage observation (roof set has since been replaced;",
    )
  )
    return {
      kind: "superseded",
      code: "replaced-roof",
      title: "Earlier roof observations",
    };
  if (
    /threshold\/sill is provisional \(0 mm\)/i.test(i.message) &&
    !/conflict|overlap|exceeds|off its wall|missing host/i.test(i.message)
  )
    return {
      kind: "assumption",
      code: "nominal-threshold",
      title:
        "Floor-level openings use a nominal zero threshold; local finish offsets are unverified.",
    };
  if (
    /^shell-.+-thickness$/.test(i.id) &&
    /wall thickness is a calibrated visual estimate/.test(i.message)
  )
    return {
      kind: "assumption",
      code: "modeled-thickness",
      title:
        "Wall thickness uses the modeled assembly size, not a verified stud size.",
    };
  return { kind: "action", code: i.id, title: i.message };
}

export function activeObservations(model: BuildingModel) {
  return (model.unresolvedObservations ?? []).filter(
    (o) =>
      !o.reason.startsWith(
        "Earlier shell-stage roof proposal, superseded by the current roof set.",
      ),
  );
}

export function reviewBasis(model: BuildingModel, id: string) {
  if (
    ![
      "live-schedule-roof",
      "live-schedule-quantity",
      "live-schedule-dimensions",
    ].includes(id)
  )
    return;
  return JSON.stringify([
    model.scheduleEntries?.map((r) => [
      r.id,
      r.kind,
      r.tag,
      r.tagRole,
      r.quantity,
      r.operation,
      r.width,
      r.height,
      r.sill,
      r.label,
      r.evidence.map((e) => [e.planId, e.page, e.sheet, e.region, e.note]),
    ]),
    id === "live-schedule-roof"
      ? model.roofs.map((r) => [r.id, r.levelId, r.vertices, r.voids])
      : model.openings.map((o) => [
          o.id,
          o.wallId,
          o.kind,
          o.tag,
          o.width,
          o.height,
          o.sill,
        ]),
  ]);
}

export function canRecordDecision(model: BuildingModel, i: Finding) {
  if (i.id.startsWith("live-schedule-"))
    return (
      i.severity === "warning" &&
      [
        "live-schedule-roof",
        "live-schedule-quantity",
        "live-schedule-dimensions",
      ].includes(i.id)
    );
  return (
    model.issues.includes(i) &&
    !i.id.startsWith("validation-") &&
    !activeObservations(model).some(
      (o) =>
        i.elementId === o.id ||
        i.message === (o.label || o.id) + ": " + o.reason,
    )
  );
}

export function reviewPriority(group: FindingGroup) {
  if (
    group.issues.some((i) => i.severity === "error") ||
    /^task:(wall-openings|schedule-conflicts|walls-source|room-outlines|level-)/.test(
      group.key,
    ) ||
    group.issues.some((i) =>
      /differs from printed clear|invalid part outline|crosses the floor boundary/i.test(
        i.message,
      ),
    )
  )
    return 0;
  if (
    /^task:(wall|rough|opening|uncertain-openings|sills|provisional-sills|corner-glazing|service-walls|datum|trace)/.test(
      group.key,
    )
  )
    return 1;
  if (
    /^task:(room|estimated-heights|ceiling-source|supports|roof|skylights)/.test(
      group.key,
    )
  )
    return 2;
  return 3;
}

export function decisionNotes(model: BuildingModel, group: FindingGroup) {
  return group.issues.filter(
    (i) =>
      canRecordDecision(model, i) &&
      !group.issues.some(
        (other) =>
          other !== i && other.id === i.id && other.message !== i.message,
      ),
  );
}

// Shared confirmations only cover source warnings. Corrective work, live
// schedule decisions and validation never participate in a select-all.
export function sharedNotes(model: BuildingModel, group: FindingGroup) {
  if (reviewPriority(group) === 0) return [];
  return decisionNotes(model, group).filter(
    (i) =>
      i.severity === "warning" &&
      !i.id.startsWith("live-") &&
      model.issues.includes(i),
  );
}

export function recordReview(
  model: BuildingModel,
  groupKey: string,
  ids: string[],
  reason: string,
) {
  if (!reason.trim()) return model;
  const group = modelFindings(model).actions.find((g) => g.key === groupKey);
  if (!group) return model;
  const selected = new Set(ids);
  const eligible =
    selected.size > 1 ? sharedNotes(model, group) : decisionNotes(model, group);
  if (
    !selected.size ||
    (selected.size > 1 &&
      group.issues.some((i) => selected.has(i.id) && !eligible.includes(i)))
  )
    return model;
  const next = structuredClone(model);
  for (const i of eligible) {
    if (!selected.has(i.id)) continue;
    const index = model.issues.indexOf(i);
    if (index === -1) {
      const basis = reviewBasis(model, i.id);
      if (!basis) continue;
      next.issues.push({
        ...i,
        resolved: true,
        resolution: reason.trim(),
        finding: { kind: "information", code: "accepted-limitation", basis },
      });
    } else {
      next.issues[index].resolved = true;
      next.issues[index].resolution = reason.trim();
    }
  }
  return next;
}

export function modelFindings(model: BuildingModel) {
  const validation = validateModel(model);
  const coverage = scheduleCoverage(model, validation);
  const rules = reviewRules(model, coverage);
  const checks = new Set(
    validation.map((i) => `${i.elementId ?? ""}|${i.message}`),
  );
  const findings: Finding[] = model.issues.map((i) => {
    // Only machine validation records are recomputed this way. Source warnings
    // must not disappear merely because the model passes geometric validation.
    if (
      i.id.startsWith("validation-") &&
      !checks.has(`${i.elementId ?? ""}|${i.message}`)
    )
      return {
        ...i,
        finding: {
          kind: "superseded",
          code: "validation",
          supersededBy: "current-validation",
        },
      };
    if (i.finding?.code === "accepted-limitation" && !i.resolved)
      return {
        ...i,
        finding: { kind: "information", code: "accepted-limitation" },
      };
    return i;
  });
  for (const check of scheduleChecks(coverage)) {
    // Only an explicitly reviewed limitation can be acknowledged. A changed
    // schedule or roof must present the check again. Geometry errors stay live.
    if (
      check.severity === "warning" &&
      model.issues.some(
        (i) =>
          i.resolved &&
          i.id === check.id &&
          i.message === check.message &&
          i.finding?.basis === reviewBasis(model, check.id),
      )
    )
      continue;
    findings.push(check);
  }
  for (const i of validation) {
    // A historical acknowledgement cannot silence a currently failing check.
    if (
      !findings.some(
        (f) =>
          !f.resolved &&
          classification(f).kind !== "superseded" &&
          f.message === i.message &&
          f.elementId === i.elementId,
      )
    )
      findings.push(i);
  }
  for (const o of activeObservations(model)) {
    if (
      !findings.some(
        (i) =>
          !i.resolved &&
          classification(i).kind === "action" &&
          (i.elementId === o.id ||
            (i.message.includes(o.reason) &&
              i.message.includes(o.label || o.id))),
      )
    )
      findings.push({
        id: `observation-${o.id}`,
        elementId: o.id,
        severity: "warning",
        message: `${o.label || o.id}: ${o.reason}`,
        resolved: false,
        resolution: "",
      });
  }
  const groups = new Map<string, FindingGroup>();
  for (const [index, i] of findings.entries()) {
    const automatic = rules.automatic(i);
    const c = automatic
      ? { ...automatic, title: i.message }
      : classification(i);
    findings[index] = {
      ...i,
      finding: { ...i.finding, kind: c.kind, code: c.code },
    };
    const kind = i.resolved ? "information" : c.kind;
    const task = kind === "action" ? rules.route(i) : undefined;
    const key = task
      ? "task:" + task.code
      : kind === "assumption" || kind === "superseded"
        ? `${kind}:${c.code}`
        : `${kind}:${i.elementId ?? ""}:${i.message.trim()}`;
    const group = groups.get(key) ?? {
      key,
      kind,
      title: task?.title ?? c.title,
      levelId: task?.levelId,
      issues: [],
    };
    group.issues.push(i);
    groups.set(key, group);
  }
  const all = [...groups.values()];
  return {
    actions: all
      .filter((g) => g.kind === "action")
      .sort(
        (a, b) =>
          reviewPriority(a) - reviewPriority(b) ||
          Number(b.issues.some((i) => i.severity === "error")) -
            Number(a.issues.some((i) => i.severity === "error")),
      ),
    assumptions: all.filter((g) => g.kind === "assumption"),
    history: all.filter(
      (g) => g.kind === "information" || g.kind === "superseded",
    ),
    coverage,
    validation,
    records: findings,
    observations: activeObservations(model),
    rawIssueCount: model.issues.length,
    unconfirmedRooms: (model.trussZones ?? []).filter((r) => !r.confirmed)
      .length,
    missingRoomHeights: (model.trussZones ?? []).filter(
      (r) => r.heightUnresolved || r.ceilingHeight <= 0,
    ).length,
  };
}

/** Persist classifications without resolving findings or claiming human review. */
export function refreshFindings(model: BuildingModel): BuildingModel {
  const result = structuredClone(model);
  const current = validateModel(result);
  const rules = reviewRules(result, scheduleCoverage(result, current));
  result.issues = result.issues.map((i) => {
    const c = rules.automatic(i) ?? classification(i);
    if (
      i.id.startsWith("validation-") &&
      !current.some(
        (v) => v.elementId === i.elementId && v.message === i.message,
      )
    )
      return {
        ...i,
        finding: {
          kind: "superseded",
          code: "validation",
          supersededBy: "current-validation",
        },
      };
    if (
      i.id.startsWith("validation-") &&
      current.some(
        (v) => v.elementId === i.elementId && v.message === i.message,
      )
    )
      return { ...i, finding: { kind: "action", code: "validation" } };
    return { ...i, finding: { ...i.finding, kind: c.kind, code: c.code } };
  });
  return result;
}
