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
  const retries = new Map<string, Task>();
  for (const { source, prior, data } of coverage.placements.candidates) {
    if (!prior) continue;
    const pair = task(
      "retry-" + prior.id,
      "Check " + data.tag + " · two attempts to place one " + data.kind,
    );
    for (const o of [source, prior])
      retries.set((o.label || o.id) + ": " + o.reason, pair);
  }
  const printedRooms = new Map<string, { axis: string; target: number }[]>();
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
      if (
        o.kind === "room-zone" &&
        o.reason.startsWith("Room crosses the floor boundary") &&
        raw?.label === o.label &&
        !byId.has(o.id)
      ) {
        for (const [axis, measurement] of [
          ["width", raw.clearWidth],
          ["depth", raw.clearDepth],
        ] as const) {
          if (
            measurement?.estimated === false &&
            Number.isFinite(measurement.valueMm) &&
            measurement.valueMm > 0 &&
            Array.isArray(measurement.evidence) &&
            measurement.evidence.some(
              (e: { planId: string; page: number }) =>
                e?.planId &&
                o.evidence.some(
                  (a) => a.planId === e.planId && a.page === e.page,
                ),
            )
          ) {
            printedRooms.set(o.id, [
              ...(printedRooms.get(o.id) ?? []),
              { axis, target: measurement.valueMm },
            ]);
          }
        }
      }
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
    if (/^opening-review-\d+$/.test(i.id)) {
      const gate =
        /^([\w.-]+) is the driveway gate, [\d′″ .×-]+ in the rendered schedule\. It has no enclosed building wall host\.$/.exec(
          t,
        );
      const shower =
        /^([\w.-]+) and ([\w.-]+) are located shower enclosure swings, each scheduled [\d′″ .×-]+\. Neither has a supported framed wall host or a documented curb\/threshold height; retain them as shower-enclosure items, not partition cuts\.$/.exec(
          t,
        );
      const scoped = (tags: string[], scope: string) =>
        tags.every(
          (tag) =>
            coverage.rows.filter((r) => r.tag === tag).length === 1 &&
            coverage.rows.some(
              (r) => r.tag === tag && coverage.scopes.get(r.id) === scope,
            ) &&
            !coverage.conflicts.includes(tag.toUpperCase()),
        );
      if (
        (gate && scoped(gate.slice(1), "site")) ||
        (shower && scoped(shower.slice(1), "enclosure"))
      )
        return history("non-wall-scope", "information");
    }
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
    if (retries.has(t)) return retries.get(t);
    const dim = printedDimension(i);
    if (
      dim &&
      printedRooms
        .get(i.elementId!)
        ?.some(
          (p) => p.axis === dim.axis && Math.abs(p.target - dim.target) < 1.53,
        )
    )
      return task(
        "room-outlines",
        "Resolve room outlines and dimension conflicts",
      );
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
    const missingSills =
      /^([\w., -]+) (?:have|has) no reliable sill dimension in the supplied sheets; their vertical placement remains unresolved\.$/.exec(
        t,
      );
    if (
      i.id === "live-schedule-wall" ||
      gapObservations.has(t) ||
      (missingSills &&
        missingSills[1]
          .split(/, | and /)
          .every((tag) =>
            coverage.gaps.some((g) => g.kind === "window" && g.tag === tag),
          ))
    )
      return task("wall-openings", "Place the missing wall openings");
    if (i.severity === "error") return;
    const zone = byId.get(i.elementId ?? "");
    if (
      zone &&
      ((/^(faces|passage|steps?|band)-room-/.test(i.id) &&
        i.id.endsWith("-" + zone.id)) ||
        (i.id.startsWith("validation-") && t === roomReminder) ||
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
  // Route unclassified extraction notes by subject, leaving validation and
  // unknown sources independent. Never move an error into a shared decision.
  function related(i: Issue): Task | undefined {
    if (i.severity === "error") return;
    const t = i.message;
    if (isRoom(i)) {
      const zone = byId.get(i.elementId ?? "");
      const level = model.levels.find((l) => l.id === zone?.levelId);
      const scope = level ? "-" + level.id : "";
      const suffix = level ? " · " + level.label : "";
      if (/the ceiling height is a graphical estimate\./i.test(t))
        return task(
          "estimated-heights" + scope,
          "Verify estimated ceiling heights against sections" + suffix,
        );
      if (
        /invalid part outline|crosses the floor boundary|overlap|fitted (width|depth)|printed (width|depth)|wall faces? disagree/i.test(
          t,
        )
      )
        return task(
          "room-outlines" + scope,
          "Resolve room outlines and dimension conflicts" + suffix,
        );
      if (
        /partial truss|unsupported|truss (coverage|support)|span ends?/i.test(t)
      )
        return task(
          "supports" + scope,
          "Check wall support for incomplete truss spans" + suffix,
        );
      if (/height|ceiling|\bRCP\b|local datum|underside/i.test(t))
        return task(
          "ceiling-source" + scope,
          "Check missing heights and local ceiling exceptions" + suffix,
        );
    }
    if (/^wall-fit-/.test(i.id))
      return task(
        "wall-fits",
        "Check wall adjustments against printed dimensions",
      );
    if (!/^(source-|shell-|opening-review-|detail-review-)/.test(i.id)) return;
    if (/wall-top profile omitted/i.test(t))
      return task(
        "wall-profiles",
        "Check omitted wall-top profiles against elevations",
      );
    if (/skylight|roof[- ]host|framed roof opening|\bSK\.[A-Z]\b/i.test(t))
      return task(
        "skylights",
        "Coordinate skylight cutouts with the roof and ceilings",
      );
    if (/threshold\/sill is provisional/i.test(t))
      return task(
        "provisional-sills",
        "Verify provisional sill and threshold heights",
      );
    if (
      /sills? (remain|are|is)|nominal sill|thresholds?|sill heights?/i.test(t)
    )
      return task("sills", "Check sill heights and threshold levels");
    if (/shower enclosure|pool fence|site gate|shower glass/i.test(t))
      return task(
        "non-wall",
        "Check exclusions for gates and glass enclosures",
      );
    if (
      /spot[- ]level|floor datum|site elevations|\bFF \d|\bAFF\b|slab elevation/i.test(
        t,
      )
    )
      return task("datum", "Reconcile the floor datum and local level changes");
    if (
      /schedule|door|window|opening/i.test(t) &&
      /versus|discrepanc|conflict|differ|\bvs\.? |width is .*elevation/i.test(t)
    )
      return task(
        "schedule-conflicts",
        "Reconcile dimensions and tags that differ between sheets",
      );
    if (
      /opening centers|centers are approximate|traced (coordinates|geometry)|architectural trace/i.test(
        t,
      )
    )
      return task(
        "trace",
        "Verify traced dimensions and offsets against the plan",
      );
    if (/roof|eaves|overhangs?|attic|awning|parapet/i.test(t))
      return task("roof", "Check roof planes, edges and elevations");
    if (/walls?|perimeter runs|partition/i.test(t))
      return task("wall-runs", "Check modeled wall runs and thicknesses");
    if (/schedule|doors?|windows?|openings?|handing/i.test(t))
      return task(
        "opening-source",
        "Check door and window details against schedules",
      );
  }
  return { automatic, route: (i: Issue) => route(i) ?? related(i) };
}
