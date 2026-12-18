import { placementSources } from "./placement-sources";
import { validateModel, type BuildingModel } from "./model";

type Row = NonNullable<BuildingModel["scheduleEntries"]>[number];
type Scope = "wall" | "roof" | "site" | "enclosure";
const normalize = (v: string) => v.trim().toUpperCase();
const key = (row: Pick<Row, "tag" | "kind">) =>
  row.kind + ":" + normalize(row.tag);

// Tags, sheet names and incidental mentions in evidence do not establish a host.
export function scheduleScope(row: Row): Scope {
  const text = row.operation.trim() || row.label;
  if (
    /\b(no|not|possible|possibly|unknown|or|except|adjacent|beside|near|verify|uncertain)\b|[?\/]/i.test(
      text,
    )
  )
    return "wall";
  if (
    row.kind === "window" &&
    /\bskylights?\b/i.test(text) &&
    !/\b(wall|window|vertical)\b/i.test(text)
  )
    return "roof";
  if (row.kind === "door") {
    if (
      row.evidence.length &&
      !/\b(?:possible|unknown|verify|or|garage|entry|uncertain|not|wall)\b|[?\/]/i.test(
        row.label,
      )
    ) {
      if (
        /^automated dual swing$/i.test(text) &&
        /\bvehicular gate\b/i.test(row.label)
      )
        return "site";
      if (
        /^swing gate$/i.test(text) &&
        /\bgate\b/i.test(row.label) &&
        row.evidence.some((e) =>
          /not an enclosed shell opening|site gate|fence gate/i.test(e.note),
        )
      )
        return "site";
      if (/^shower swing$/i.test(text)) return "enclosure";
    }
    if (
      /\b(vehicular|driveway|site|fence|hog[- ]wire|garden|pedestrian) gates?\b/i.test(
        text,
      )
    )
      return "site";
    if (
      /\b(glass shower (swing|doors?)|shower (glass|enclosure) doors?)\b/i.test(
        text,
      )
    )
      return "enclosure";
  }
  return "wall";
}

export function scheduleCoverage(
  model: BuildingModel,
  validation = validateModel(model),
) {
  const invalid = new Set(
    validation.filter((v) => v.severity === "error").map((v) => v.elementId),
  );
  const scopes = new Map<string, Scope>();
  const placements = placementSources(model);
  const rows = [...(model.scheduleEntries ?? []), ...placements.restored];
  const byTag = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const set = byTag.get(k) ?? [];
    set.push(row);
    byTag.set(k, set);
  }
  const counts = new Map<string, number>();
  const mismatches = new Set<string>();
  for (const o of model.openings) {
    if (
      !o.wallId ||
      !o.tag.trim() ||
      invalid.has(o.id) ||
      invalid.has(o.wallId) ||
      invalid.has(o.levelId)
    )
      continue;
    const matches = byTag.get(key(o));
    if (matches?.length === 1) {
      const row = matches[0];
      if (
        (row.width !== null && Math.abs(o.width - row.width) > 1) ||
        (row.height !== null && Math.abs(o.height - row.height) > 1) ||
        (row.sill !== null && Math.abs(o.sill - row.sill) > 1)
      )
        mismatches.add(normalize(o.tag));
    }
    counts.set(key(o), (counts.get(key(o)) ?? 0) + 1);
  }
  const gaps: { tag: string; kind: Row["kind"]; missing: number }[] = [];
  const uncertain: string[] = [],
    conflicts: string[] = [];
  const roof: string[] = [],
    site: string[] = [],
    enclosure: string[] = [];
  for (const [k, group] of byTag) {
    const scope = scheduleScope(group[0]),
      tag = normalize(group[0].tag);
    const mixed = group.some((r) => scheduleScope(r) !== scope);
    const placed = counts.get(k) ?? 0;
    for (const row of group) scopes.set(row.id, mixed ? "wall" : scope);
    if (!mixed && scope !== "wall") {
      for (const r of group)
        ({ roof, site, enclosure })[scope].push(r.tag || r.label);
      if (placed) conflicts.push(tag);
      continue;
    }
    // Consume each placement once. Duplicate rows might describe the same
    // instance, so report the ambiguity without claiming a confirmed quantity.
    if (
      !tag ||
      mixed ||
      group.length > 1 ||
      group.some(
        (r) => r.tagRole === "unknown" || (r.tagRole === "type" && !r.quantity),
      )
    ) {
      uncertain.push(tag || group[0].label || "Untagged row");
    }
    const expected = Math.max(
      ...group.map((r) => r.quantity ?? (r.tagRole === "instance" ? 1 : 0)),
    );
    if (tag && expected > placed)
      gaps.push({ tag, kind: group[0].kind, missing: expected - placed });
    if (tag && group.length === 1 && expected && placed > expected)
      conflicts.push(tag);
  }
  return {
    placements,
    rows,
    scopes,
    gaps,
    uncertain,
    mismatches: [...mismatches],
    conflicts,
    roof,
    site,
    enclosure,
    missing: gaps.reduce((n, g) => n + g.missing, 0),
  };
}

export function scheduleChecks(coverage: ReturnType<typeof scheduleCoverage>) {
  const { missing, gaps, uncertain, conflicts, roof } = coverage;
  const issues: BuildingModel["issues"] = [];
  const add = (key: string, message: string, severity: "warning" | "error") =>
    issues.push({
      id: "live-schedule-" + key,
      elementId: null,
      message,
      severity,
      resolved: false,
      resolution: "",
    });
  if (missing)
    add(
      "wall",
      missing +
        " scheduled wall opening" +
        (missing === 1 ? "" : "s") +
        " without valid placements · " +
        gaps
          .map((g) => g.tag + (g.missing > 1 ? " × " + g.missing : ""))
          .join(", "),
      "error",
    );
  if (uncertain.length)
    add(
      "quantity",
      "Check repeated tags, unknown quantities or conflicting schedule rows · " +
        uncertain.join(", "),
      "warning",
    );
  if (coverage.mismatches.length)
    add(
      "dimensions",
      "Placed sizes or sills differ from schedule rows · " +
        coverage.mismatches.join(", "),
      "warning",
    );
  if (conflicts.length)
    add(
      "conflict",
      "Check extra placements or non-wall items installed on walls · " +
        conflicts.join(", "),
      "error",
    );
  if (roof.length)
    add(
      "roof",
      roof.length +
        " skylight schedule row" +
        (roof.length === 1 ? "" : "s") +
        " · verify roof cutouts and ceiling clearance. Wall placements cannot establish roof coverage.",
      "warning",
    );
  return issues;
}
