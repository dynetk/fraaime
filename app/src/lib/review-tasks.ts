import type { BuildingModel } from "./model";
import type { scheduleCoverage } from "./schedule-coverage";
import { printedDimension } from "./room-dimensions";
import { zoneFitsFloor } from "./trusses";

type Issue = BuildingModel["issues"][number];
type Coverage = ReturnType<typeof scheduleCoverage>;
type Task = { code: string; title: string; levelId?: string };
const task = (code: string, title: string): Task => ({ code, title });
const roomReminder =
  "Review room boundaries and ceiling height before generating trusses.";
const isRoom = (i: Issue) => /^rooms-.+-\d+$/.test(i.id);
const missingHeight = (z: NonNullable<BuildingModel["trussZones"]>[number]) =>
  z.heightUnresolved || z.ceilingHeight <= 0;

// A single open-air void must survive in both footprints. Compare edges in
// either winding order. Extra roof surfaces require independent checking.
function courtyardPreserved(model: BuildingModel) {
  if (model.levels.length !== 1 || model.roofs.length !== 1) return false;
  const [level] = model.levels,
    [roof] = model.roofs;
  if (
    level.id !== roof.levelId ||
    level.voids.length !== 1 ||
    roof.voids?.length !== 1
  )
    return false;
  const [floor] = level.voids,
    [hole] = roof.voids;
  if (floor.length < 3 || floor.length !== hole.length) return false;
  const start = hole.findIndex(
    (p) => p[0] === floor[0][0] && p[2] === floor[0][1],
  );
  return (
    start >= 0 &&
    [1, -1].some((dir) =>
      floor.every(([x, y], n) => {
        const p = hole[(start + dir * n + hole.length) % hole.length];
        return p[0] === x && p[2] === y;
      }),
    ) &&
    (model.trussZones ?? []).every((z) => zoneFitsFloor(z, level))
  );
}

export function reviewRules(model: BuildingModel, coverage: Coverage) {
  const rooms = model.trussZones ?? [],
    byId = new Map(rooms.map((z) => [z.id, z]));
  const placed = model.openings.length > 0 && !!model.scheduleEntries?.length;
  const missingLevels = new Map(
    (model.unresolvedObservations ?? [])
      .filter(
        (o) => o.kind === "level" && !model.levels.some((l) => l.id === o.id),
      )
      .map((o) => [o.id, o.label || o.id]),
  );
  const dependent = new Map<string, Task>();
  const gapTags = new Set(coverage.gaps.map((g) => g.tag));
  const gapObservations = new Set<string>();
  for (const o of model.unresolvedObservations ?? []) {
    const message = (o.label || o.id) + ": " + o.reason;
    try {
      const raw = JSON.parse(o.raw);
      const levelId = o.kind === "level" ? o.id : raw?.levelId;
      if (
        missingLevels.has(levelId) &&
        [
          "level",
          "interior-wall",
          "exterior-wall",
          "room-zone",
          "roof",
        ].includes(o.kind)
      )
        dependent.set(
          message,
          task(
            "level-" + levelId,
            "Resolve the missing level before placing its elements · " +
              missingLevels.get(levelId),
          ),
        );
      if (o.kind !== "opening" || typeof raw?.tag !== "string") continue;
      const tag = raw.tag.trim().toUpperCase();
      if (coverage.gaps.some((g) => g.tag === tag && g.kind === raw.kind))
        gapObservations.add(message);
      else if (coverage.uncertain.includes(tag))
        dependent.set(
          message,
          task(
            "uncertain-openings",
            "Locate omitted openings and check schedule quantities",
          ),
        );
    } catch {
      /* Unrecognized legacy evidence stays independent. */
    }
  }
  const history = (
    code: string,
    kind: "superseded" | "information" = "superseded",
  ) => ({ code, kind });
  function automatic(i: Issue) {
    const t = i.message;
    if (
      model.scheduleEntries?.length &&
      ((i.id === "coverage-no-openings" &&
        t.startsWith(
          "Opening tags/schedules were found but no openings were placed.",
        )) ||
        (i.id === "coverage-unmatched-openings" &&
          t.startsWith(
            "Schedule entries remain unmatched or under-counted:",
          )) ||
        (/^opening-review-\d+$/.test(i.id) &&
          /^Current opening reconciliation: \d+ doors and \d+ windows placed\./.test(
            t,
          ) &&
          t.endsWith(
            "Placement, operation and threshold review is still required.",
          )))
    )
      return history("live-schedule");
    if (i.severity === "error") return;
    if (
      i.id === "shell-review" &&
      model.detailProvenance &&
      placed &&
      model.walls.length &&
      model.roofs.length &&
      t ===
        "Draft shell only: interior partitions, detailed framing, and unresolved openings may be omitted. Review against the complete source set."
    )
      return history("detailed-shell");
    if (/^(opening|detail)-review-\d+$/.test(i.id)) {
      const removed = t.split(": source-backed wall correction — ");
      if (
        removed.length === 2 &&
        removed[0] &&
        !model.walls.some((w) => w.label === removed[0])
      )
        return history("applied-wall-correction", "information");
      if (
        /^Projected roof coverage is approximately (9[5-9]|100)\.\d% of enclosed floor footprints\. Coverage is not a test of slope accuracy, drainage, wall-to-roof closure or engineering\.$/.test(
          t,
        ) &&
        model.roofs.length &&
        model.detailProvenance &&
        model.detailProvenance.roofCoverage >= 0.95
      )
        return history("roof-coverage", "information");
      if (
        placed &&
        /^Opening placement is intentionally deferred: openings=\[\]\./.test(
          t,
        ) &&
        t.includes("focused reconciliation stage") &&
        t.endsWith("door rough-opening basis remains unknown.")
      )
        return history("opening-stage");
      if (
        placed &&
        t.startsWith("All ") &&
        t.includes("existing opening IDs were audited") &&
        t.includes("No unchanged duplicate is added") &&
        new Set(model.openings.map((o) => o.id)).size === model.openings.length
      )
        return history("replacement-log", "information");
    }
    if (!isRoom(i)) return;
    const z = byId.get(i.elementId ?? "");
    if (z) {
      // The current per-room validator and guided review own this prerequisite.
      // No independent acknowledgement of a historical prompt is meaningful.
      if (
        t.endsWith(
          ": ceiling height required. The outline is retained for editing; no trusses or quantities are generated until a source-backed height is entered.",
        ) &&
        (!z.confirmed || !missingHeight(z))
      )
        return history("current-height");
      if (
        t.endsWith(
          ": confirm the source dimensions and local ceiling datum; this candidate is unverified.",
        ) &&
        ((z.confirmed && !missingHeight(z)) ||
          (!z.confirmed &&
            (missingHeight(z) ||
              model.issues.some(
                (j) => j.elementId === z.id && printedDimension(j),
              ))))
      )
        return history("current-room-review");
      const dim = printedDimension(i);
      if (dim && Math.abs(z[dim.axis] - dim.target) <= dim.tolerance)
        return history("printed-dimension");
    }
    if (
      /^Courtyard\b.*excluded as open-air void:/.test(t) &&
      t.endsWith("No ceiling or shared-floor assembly may cover it.") &&
      courtyardPreserved(model)
    )
      return history("preserved-courtyard", "information");
    if (
      rooms.length &&
      t.startsWith(
        "Every returned zone is an unconfirmed human-review candidate.",
      ) &&
      t.endsWith(
        "This is steel visualization only, not structural design or span/load approval.",
      )
    )
      return history("room-status", "information");
  }
  // This only routes evidence into work on the same model feature. It never
  // grants review, resolves an issue, or substitutes for geometry validation.
  function route(i: Issue): Task | undefined {
    const t = i.message;
    if (dependent.has(t)) return dependent.get(t);
    if (i.id === "live-schedule-dimensions")
      return task(
        "schedule-conflicts",
        "Reconcile dimensions and tags that differ between sheets",
      );
    if (i.id === "live-schedule-quantity")
      return task(
        "uncertain-openings",
        "Locate omitted openings and check schedule quantities",
      );
    if (i.id === "live-schedule-wall" || gapObservations.has(t))
      return task("wall-openings", "Place the missing wall openings");
    if (i.severity === "error") return;
    const zone = byId.get(i.elementId ?? "");
    if (
      zone &&
      ((i.id.startsWith("validation-") && t === roomReminder) ||
        (isRoom(i) &&
          (printedDimension(i) ||
            /: (ceiling height required\. The outline is retained|confirm the source dimensions and local ceiling datum; this candidate is unverified\.$)/.test(
              t,
            ))))
    ) {
      const level = model.levels.find((l) => l.id === zone.levelId);
      return {
        code: "rooms-" + zone.levelId,
        levelId: zone.levelId,
        title:
          "Check room dimensions and heights · " +
          (level?.label ?? zone.levelId),
      };
    }
    if (i.id === "live-schedule-roof")
      return task(
        "skylights",
        "Coordinate skylight cutouts with the roof and ceilings",
      );
    if (!/^(rooms-|source-|shell-|opening-review-|detail-review-)/.test(i.id))
      return;
    if (
      coverage.roof.length &&
      /skylights?/i.test(t) &&
      /uncut|roof-host opening|ceiling-opening coordination/i.test(t)
    )
      return task(
        "skylights",
        "Coordinate skylight cutouts with the roof and ceilings",
      );
    if (
      /datum/i.test(t) &&
      /spot elevations?|retained section datum|retain main datum|datum discrepancy/i.test(
        t,
      ) &&
      /floor|threshold|garage|FF |F\.F\./i.test(t)
    )
      return task("datum", "Reconcile the floor datum and local level changes");
    if (isRoom(i)) {
      if (
        rooms.length &&
        model.levels.length === 1 &&
        /have null heights\. No supplied RCP|do not fully reconcile graphically with their printed dimensions/.test(
          t,
        )
      )
        return {
          code: "rooms-" + model.levels[0].id,
          levelId: model.levels[0].id,
          title: "Check room dimensions and heights · " + model.levels[0].label,
        };
      if (
        /source\/model conflicts|model .{0,20}boundary is incomplete|incorrectly associated with a remote/i.test(
          t,
        )
      )
        return task(
          "walls-source",
          "Correct wall runs that disagree with the plan",
        );
      if (
        /\bpage \d+ \[/.test(t) &&
        /ceiling|truss|support|underside|enclosure|decomposition|four-corner zone/i.test(
          t,
        )
      )
        return task(
          "room-coverage",
          "Check spaces without complete room or truss coverage",
        );
      return;
    }
    if (
      /schedule.{0,35}(conflicts?|conflicting)|width conflicts?:.*schedule|labels the .*plan placements/i.test(
        t,
      )
    )
      return task(
        "schedule-conflicts",
        "Reconcile dimensions and tags that differ between sheets",
      );
    if (/rough openings?/i.test(t) && /dimensionBasis|clearance/.test(t))
      return task("rough", "Verify rough openings before framing");
    if (
      /gate.*(fence|site)|site fences|shower-glass enclosures/i.test(t) &&
      !/pantry/i.test(t)
    )
      return task(
        "non-wall",
        "Check exclusions for gates and glass enclosures",
      );
    if (/corner (units|assemblies)/i.test(t))
      return task("corner-glazing", "Check both legs of corner glazing");
    if (/no resolved sill|sill.*counter|counter.*sill/i.test(t))
      return task(
        "sills",
        "Locate missing window sills and check adjacent counters",
      );
    if (
      coverage.missing &&
      (/opening hosts for review|remain unplaced pending|unplaced exterior schedule|remains unmatched|blocking host|no supplied .*host|no supplied .*wall|do not apply opening|stepped entry zone|interior glass pocket doors/i.test(
        t,
      ) ||
        ([...gapTags].some((tag) => t.toUpperCase().includes(tag)) &&
          /host|jamb|slider/i.test(t)))
    )
      return task("wall-openings", "Place the missing wall openings");
    if (
      i.elementId &&
      model.roofs.some((r) => r.id === i.elementId) &&
      /roof|drain|slope|pitched|ridge/i.test(t)
    )
      return task("roof", "Check roof slopes, drainage and parapet elevations");
    if (
      /nominal (planar|low-slope)|roof is deliberately nominal|roof\/parapet top|tapered drainage/i.test(
        t,
      )
    )
      return task("roof", "Check roof slopes, drainage and parapet elevations");
    if (
      /primary (story|wall) height|inherits the primary|chimney projections/i.test(
        t,
      )
    )
      return task("wall-height", "Check wall tops and local height exceptions");
    if (
      /mechanical .*(access face|service block|access-face|service-wing)/i.test(
        t,
      )
    )
      return task(
        "service-walls",
        "Check mechanical room walls and access faces",
      );
    if (
      /wall portions were trimmed|base-wall audit|partition endpoints|minor .*returns/i.test(
        t,
      )
    )
      return task(
        "wall-junctions",
        "Verify small returns and trimmed wall junctions",
      );
    if (
      /outline traced from plan imagery|all traced geometry and opening offsets|returned centers are normalized/i.test(
        t,
      )
    )
      return task(
        "trace",
        "Verify traced dimensions and offsets against the plan",
      );
    if (
      placed &&
      t.startsWith("This is a provisional reconciliation,") &&
      t.includes("host constructions, corner legs and vertical datums")
    )
      return task("rough", "Verify rough openings before framing");
  }
  return { automatic, route };
}
