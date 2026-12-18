import { addWithheldPart } from "../src/lib/room-inventory";
import { applyPlacement, placementPreviews } from "../src/lib/placement-review";
import assert from "node:assert/strict";
import test from "node:test";
import { blankModel, ModelSchema, type BuildingModel } from "../src/lib/model";
import {
  modelFindings,
  refreshFindings,
  recordReview,
} from "../src/lib/model-findings";
import { applyRoomFits, roomFits } from "../src/lib/room-dimensions";
import { openingDiagnostics } from "../src/lib/opening-diagnostics";
import { scheduleCoverage, scheduleScope } from "../src/lib/schedule-coverage";
import { buildEstimate, estimateCsv } from "../src/lib/estimate";
import { modelTrusses } from "../src/lib/trusses";
const base = {
  id: "L",
  label: "Main",
  inferred: true,
  evidence: [{ page: 1, planId: "p", sheet: "1", region: null, note: "plan" }],
};
const wall = (id: string, x: number) => ({
  ...base,
  id,
  levelId: "L",
  start: [x, -2000],
  end: [x, 2000],
  height: 3000,
  thickness: 100,
});
const row = (tag: string, operation = "Fixed") => ({
  ...base,
  id: "s" + tag,
  tag,
  operation,
  tagRole: "instance" as const,
  kind: "window" as const,
  width: 900,
  height: 1200,
  sill: null,
  quantity: 1,
});
const opening = {
  ...base,
  id: "a",
  wallId: "left",
  levelId: "L",
  kind: "window" as const,
  operation: "Fixed",
  tag: "A",
  width: 900,
  height: 1200,
  sill: 100,
  offset: 0,
};
const issue = (
  id: string,
  message: string,
  elementId: string | null = null,
) => ({
  id,
  message,
  elementId,
  severity: "warning" as const,
  resolution: "",
  resolved: false,
});
function sample() {
  const m = blankModel();
  m.levels = [
    {
      ...base,
      outline: [
        [-3000, -3000],
        [3000, -3000],
        [3000, 3000],
        [-3000, 3000],
      ],
      height: 3000,
      elevation: 0,
      voids: [],
    },
  ];
  m.walls = [wall("left", -1050), wall("right", 1050)];
  return m;
}
function room() {
  const m = sample();
  m.trussZones = [
    {
      ...base,
      id: "z",
      roomId: "1",
      levelId: "L",
      center: [0, 0],
      width: 1900,
      depth: 2200,
      rotation: 0,
      confirmed: false,
      kind: "ceiling",
      upperLevelId: null,
      ceilingHeight: 0,
      heightUnresolved: true,
    },
  ];
  m.issues = [
    issue(
      "rooms-p-1",
      "Room: traced width 6.23 ft differs from printed clear width 6.56 ft. Correct walls/room against the source before confirmation.",
      "z",
    ),
    issue(
      "rooms-p-2",
      "Room: ceiling height required. The outline is retained for editing; no trusses or quantities are generated until a source-backed height is entered.",
      "z",
    ),
    issue(
      "rooms-p-3",
      "Room: confirm the source dimensions and local ceiling datum; this candidate is unverified.",
      "z",
    ),
  ];
  return m;
}
const active = (m: BuildingModel) =>
  modelFindings(m).actions.flatMap((g) => g.issues.map((i) => i.id));

test("schedule counts valid same-kind instances once, including edits and collisions", () => {
  const m = sample();
  m.scheduleEntries = [{ ...row(" a "), quantity: 2, tagRole: "type" }];
  m.openings = [opening];
  assert.equal(scheduleCoverage(m).missing, 1);
  m.openings.push({ ...opening, id: "second", offset: 1200 });
  assert.equal(scheduleCoverage(m).missing, 0);
  m.openings[1].offset = 300;
  assert.equal(scheduleCoverage(m).missing, 1);
  m.openings[1].offset = 1200;
  m.openings[1].wallId = null;
  assert.equal(scheduleCoverage(m).missing, 1);
  m.openings[1].kind = "door";
  m.openings[1].wallId = "left";
  assert.equal(scheduleCoverage(m).missing, 1);
  m.scheduleEntries.push({ ...row("A"), id: "second-row" });
  assert.deepEqual(scheduleCoverage(m).uncertain, ["A"]);
  m.scheduleEntries = [{ ...row("B"), quantity: null, tagRole: "type" }];
  assert.deepEqual(scheduleCoverage(m).uncertain, ["B"]);
  assert.equal(scheduleCoverage(m).missing, 0);
});
test("only unambiguous non-wall rows leave wall counts, with roof scope still visible", () => {
  const m = sample();
  const gate = {
    ...row("g", "Automated dual swing vehicular gate"),
    kind: "door" as const,
  };
  m.scheduleEntries = [
    row("S", "Fixed skylight"),
    gate,
    { ...gate, id: "D", tag: "D", operation: "Glass shower swing" },
    row("SK.A", "fixed"),
  ];
  const f = modelFindings(m);
  assert.equal(f.coverage.missing, 1);
  assert.equal(f.coverage.roof.length, 1);
  assert.equal(f.coverage.enclosure.length, 1);
  assert.equal(f.coverage.site.length, 1);
  for (const name of [
    "not a skylight",
    "wall window adjacent to skylight",
    "possible skylight",
    "skylight or fixed window",
  ])
    assert.equal(scheduleScope(row("K", name)), "wall");
  assert.equal(scheduleScope({ ...gate, operation: "Garage door" }), "wall");
  const estimate = buildEstimate(m);
  assert.equal(estimate.unresolvedIssues, f.actions.length);
  assert.equal(estimate.missingWallOpenings, 1);
  assert.equal(estimate.excludedRows, 2);
  assert.match(
    estimateCsv(estimate, null, false),
    /Missing scheduled wall placements/,
  );
  m.openings = [{ ...opening, tag: "S" }];
  assert.deepEqual(scheduleCoverage(m).conflicts, ["S"]);
});
test("legacy schedule totals expire, live errors cannot be acknowledged and return on deletion", () => {
  const m = sample();
  m.scheduleEntries = [row("A")];
  m.issues = [
    issue(
      "coverage-unmatched-openings",
      "Schedule entries remain unmatched or under-counted: A.",
    ),
  ];
  const fresh = refreshFindings(m);
  assert.deepEqual(active(fresh), ["live-schedule-wall"]);
  const attempted = recordReview(
    fresh,
    "task:wall-openings",
    ["live-schedule-wall"],
    "Skip",
  );
  assert.deepEqual(active(attempted), ["live-schedule-wall"]);
  attempted.openings = [opening];
  assert.deepEqual(active(attempted), []);
  attempted.openings = [];
  assert.deepEqual(active(attempted), ["live-schedule-wall"]);
  assert.equal(attempted.issues.length, 1);
});
test("explicit scope decisions survive reload and expire with changes in evidence", () => {
  const m = sample();
  m.scheduleEntries = [row("S", "Operable skylight")];
  const reviewed = ModelSchema.parse(
    refreshFindings(
      recordReview(
        m,
        "task:skylights",
        ["live-schedule-roof"],
        "Reviewed omission with owner",
      ),
    ),
  );
  assert.deepEqual(active(reviewed), []);
  reviewed.roofs.push({
    ...base,
    id: "roof",
    levelId: "L",
    vertices: [
      [0, 3000, 0],
      [1000, 3000, 0],
      [0, 3000, 1000],
    ],
  });
  assert.deepEqual(active(reviewed), ["live-schedule-roof"]);
  assert.equal(modelFindings(reviewed).coverage.roof.length, 1);
});
test("only explicitly selected source notes within one task get a decision", () => {
  const m = sample();
  m.issues = [
    issue("source-a", "Datum discrepancy: floor"),
    issue("source-b", "Datum discrepancy: floor levels"),
    issue("unknown", "Inspect beam"),
  ];
  const after = recordReview(
    m,
    "task:datum",
    ["source-a", "unknown"],
    "Checked finished floor",
  );
  assert.deepEqual(active(after), ["source-b", "unknown"]);
  assert.equal(m.issues[0].resolved, false);
});
test("room fit is reversible, rechecks rounded dimensions and never generates quantities", () => {
  const m = room();
  assert.equal(modelFindings(m).actions.length, 1);
  assert.equal(active(m).length, 2);
  const revised = refreshFindings(applyRoomFits(m));
  assert.equal(revised.trussZones![0].width, 2000);
  assert.equal(revised.trussZones![0].confirmed, false);
  assert.equal(m.trussZones![0].width, 1900);
  assert.equal(modelFindings(revised).missingRoomHeights, 1);
  assert.equal(modelTrusses(revised).members.length, 0);
  assert.deepEqual(active(revised), ["validation-0"]);
  revised.trussZones![0].width = 1900;
  assert(active(revised).includes("rooms-p-1"));
  revised.trussZones![0].confirmed = true;
  assert(modelFindings(revised).validation.some((i) => i.severity === "error"));
  assert.equal(modelTrusses(revised).members.length, 0);
});
test("reject ambiguous, partial, edited, conflicting, overlapping and courtyard fits", () => {
  for (const change of [
    (m: BuildingModel) => m.walls.push(wall("other", -1020)),
    (m: BuildingModel) => (m.walls[0].start = [-1050, 0]),
    (m: BuildingModel) => (m.trussZones![0].members = []),
    (m: BuildingModel) => (m.trussZones![0].inferred = false),
    (m: BuildingModel) => (m.trussZones![0].confirmed = true),
    (m: BuildingModel) => (m.issues[0].printedMm = 2100),
    (m: BuildingModel) =>
      m.trussZones!.push({
        ...m.trussZones![0],
        id: "other",
        center: [1901, 0],
      }),
    (m: BuildingModel) =>
      (m.levels[0].voids = [
        [
          [962, 0],
          [980, 0],
          [980, 90],
          [962, 90],
        ],
      ]),
  ]) {
    const m = room();
    change(m);
    assert.equal(roomFits(m).size, 0);
  }
});
test("courtyard evidence reactivates if a matching roof hole is lost", () => {
  const m = sample();
  const ring = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ];
  m.levels[0].voids = [ring];
  m.roofs = [
    {
      ...base,
      id: "roof",
      levelId: "L",
      vertices: m.levels[0].outline.map(([x, y]) => [x, 3000, y]),
      voids: [ring.map(([x, y]) => [x, 3000, y]).reverse()],
    },
  ];
  m.issues = [
    issue(
      "rooms-p-0",
      "Courtyard excluded as open-air void: page 8. No ceiling or shared-floor assembly may cover it.",
    ),
  ];
  const after = refreshFindings(m);
  assert.deepEqual(active(after), []);
  after.roofs[0].voids = [];
  assert.deepEqual(active(after), ["rooms-p-0"]);
});
test("diagnosis respects vertical clearance and explains unknown sills without placing anything", () => {
  const m = sample();
  m.scheduleEntries = [{ ...row("B"), width: 2000 }];
  m.openings = [{ ...opening, offset: 1400, width: 1200 }];
  const observation = {
    id: "b",
    label: "Omitted",
    kind: "opening",
    evidence: [],
    reason: "No fit",
    raw: "",
  };
  m.unresolvedObservations = [observation];
  const diagnose = (valueMm: number | null) => {
    observation.raw = JSON.stringify({
      kind: "window",
      wallId: "left",
      tag: "B",
      sill: { valueMm },
    });
    return openingDiagnostics(m, scheduleCoverage(m))[0].reason;
  };
  assert.match(diagnose(0), /1400 mm/);
  assert.doesNotMatch(diagnose(1600), /1400 mm/);
  assert.match(diagnose(null), /Sill height missing/);
  assert.equal(m.openings.length, 1);
});
test("a withheld level and its dependent walls share a correction with all evidence", () => {
  const m = sample();
  m.unresolvedObservations = ["level", "interior-wall", "interior-wall"].map(
    (kind, n) => ({
      id: n ? "w" + n : "missing",
      kind,
      label: "Item " + n,
      reason: "Missing level",
      evidence: [],
      raw: JSON.stringify({ levelId: "missing" }),
    }),
  );
  const f = modelFindings(m);
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].issues.length, 3);
  assert.equal(f.observations.length, 3);
});

test("matching tags do not hide changed dimensions and unresolved observations", () => {
  const m = sample();
  m.scheduleEntries = [row("A")];
  m.openings = [{ ...opening, width: 950 }];
  assert(active(m).includes("live-schedule-dimensions"));
  assert.equal(scheduleCoverage(m).missing, 0);
  m.openings[0].width = 900;
  assert.deepEqual(active(m), []);
  m.unresolvedObservations = [
    {
      id: "obs",
      kind: "opening",
      reason: "Missing host",
      label: "Rejected",
      raw: "{}",
      evidence: [],
    },
  ];
  m.issues = [
    {
      ...issue("old", "Rejected: Missing host", "obs"),
      finding: { kind: "superseded", code: "opening-fit" },
    },
  ];
  assert(active(m).includes("observation-obs"));
});

test("related height warnings share a floor-specific decision, preserving geometry and live checks", () => {
  const m = room();
  const zone = m.trussZones![0];
  m.levels.push({
    ...m.levels[0],
    id: "upper",
    label: "Upper",
    elevation: 4000,
  });
  m.trussZones!.push({ ...zone, id: "second", levelId: "upper" });
  const estimate = (name: string) =>
    name +
    ": the ceiling height is a graphical estimate. Verify the local datum against a dimensioned section.";
  m.issues = [
    issue("rooms-p-1", estimate("Bedroom"), "z"),
    issue("rooms-p-2", estimate("Alcove"), "z"),
    issue("rooms-p-3", estimate("Bedroom"), "second"),
    issue(
      "detail-review-1",
      "Wall-top profile omitted: needs ordered endpoints and section/elevation evidence.",
    ),
    {
      ...issue("source-stop", "Resolve conflicting dimensions"),
      severity: "error",
    },
  ];
  const f = modelFindings(m);
  assert.equal(f.actions[0].issues[0].id, "source-stop");
  const key = "task:estimated-heights-L";
  const group = f.actions.find((g) => g.key === key)!;
  assert.equal(group.issues.length, 2);
  assert(
    f.actions.findIndex((g) => g.key === "task:wall-profiles") <
      f.actions.indexOf(group),
  );
  const ids = group.issues.map((i) => i.id);
  assert.equal(recordReview(m, key, ids, "  "), m);
  const result = ModelSchema.parse(
    recordReview(m, key, ids, "Verified against section"),
  );
  assert.deepEqual(
    result.issues.filter((i) => i.resolved).map((i) => i.id),
    ids,
  );
  assert.equal(modelFindings(result).missingRoomHeights, 2);
  assert.deepEqual(result.trussZones, m.trussZones);
  assert(active(result).includes("rooms-p-3"));
  assert(active(result).includes("source-stop"));
  assert(!m.issues.some((i) => i.resolved));
});
test("a bulk decision cannot silence conflicting source dimensions or a live schedule requirement", () => {
  const m = sample();
  m.issues = [
    issue("source-1", "Schedule conflicts with plan"),
    issue("source-2", "Schedule conflicts with elevation"),
  ];
  m.scheduleEntries = [row("X")];
  const group = modelFindings(m).actions.find(
    (g) => g.key === "task:schedule-conflicts",
  )!;
  assert.equal(group.issues.length, 2);
  const result = recordReview(
    m,
    group.key,
    group.issues.map((i) => i.id),
    "Checked",
  );
  assert.deepEqual(active(result), active(m));
  assert(active(result).includes("live-schedule-wall"));
});

function withheld() {
  const m = sample();
  m.walls[0].id = "L-r0-w0";
  const common = { tag: "P", kind: "door" };
  const evidence = [{ ...base.evidence[0], note: "Schedule entry" }];
  const size = (valueMm: number) => ({ valueMm, estimated: false, evidence });
  const original = {
    ...common,
    levelId: "L",
    wallIndex: 0,
    ring: 0,
    offsetFraction: 0.25,
    width: { readings: [size(900)] },
    height: { readings: [size(2100)] },
  };
  const retry = {
    ...common,
    replacesOpeningId: "initial",
    wallId: m.walls[0].id,
    width: size(900),
    height: size(2100),
    operation: "Swing",
    sill: { valueMm: 0, estimated: true },
  };
  m.unresolvedObservations = [
    {
      id: "initial",
      label: "P",
      kind: "opening",
      reason: "Insufficient wall",
      evidence,
      raw: JSON.stringify(original),
    },
    {
      id: "later",
      label: "Entry",
      kind: "opening",
      reason: "Prior instance missing",
      evidence,
      raw: JSON.stringify(retry),
    },
  ];
  m.issues = [
    issue("shell-initial", "P: Insufficient wall"),
    issue("opening-review-1", "Entry: Prior instance missing", "later"),
  ];
  return m;
}
test("same-instance retries restore an omitted schedule entry, with reversible placement only after verification", () => {
  const m = withheld(),
    copy = structuredClone(m),
    f = modelFindings(m);
  assert.equal(
    f.actions.find((g) => g.key === "task:retry-initial")?.issues.length,
    2,
  );
  assert.equal(f.coverage.missing, 1);
  const [preview] = placementPreviews(m, f.coverage);
  assert.equal(preview.opening.offset, 1000);
  assert.equal(preview.estimatedSill, true);
  assert.throws(() => applyPlacement(m, preview, " "), /Record/);
  const next = applyPlacement(m, preview, "Plan and schedule checked");
  assert.deepEqual(m, copy);
  assert.equal(next.openings.length, 1);
  assert.equal(next.scheduleEntries?.length, 1);
  assert.equal(next.unresolvedObservations?.length, 0);
  assert.equal(scheduleCoverage(next).missing, 0);
  assert(next.issues.every((i) => i.resolved));
  assert.throws(() => applyPlacement(next, preview, "Same door"), /changed/);
  m.walls[0].height = 2000;
  assert.throws(() => applyPlacement(m, preview, "Low wall"), /changed/);
});
test("duplicate tags, unsupported dimensions, manual wall framing and unknown sills cannot produce placements", () => {
  for (const mutate of [
    (m: BuildingModel) =>
      m.unresolvedObservations!.push({
        ...m.unresolvedObservations![0],
        id: "third",
      }),
    (m: BuildingModel) => {
      m.unresolvedObservations![1].raw =
        m.unresolvedObservations![1].raw.replace(
          '"valueMm":900',
          '"valueMm":930',
        );
    },
    (m: BuildingModel) => {
      m.unresolvedObservations![1].raw =
        m.unresolvedObservations![1].raw.replace(
          '"valueMm":0',
          '"valueMm":null',
        );
    },
    (m: BuildingModel) => {
      m.unresolvedObservations![1].evidence = [
        { ...base.evidence[0], planId: "other" },
      ];
    },
    (m: BuildingModel) => {
      m.framingAssemblies = [
        { wallId: m.walls[0].id, spacing: 406.4, componentIds: [] },
      ];
    },
    (m: BuildingModel) => {
      m.scheduleEntries = [
        { ...row("P"), kind: "door", tagRole: "type", quantity: 2 },
      ];
    },
    (m: BuildingModel) => {
      m.openings = [{ ...opening, wallId: m.walls[0].id, offset: 1500 }];
    },
  ]) {
    const m = withheld();
    mutate(m);
    assert.equal(placementPreviews(m, scheduleCoverage(m)).length, 0);
  }
});
test("non-wall scope requires agreement and automatically reopens when the evidence changes", () => {
  const m = sample();
  const gate = {
    ...row("G", "Automated dual swing"),
    kind: "door" as const,
    label: "Type A vehicular gate",
  };
  m.scheduleEntries = [gate];
  m.issues = [
    issue(
      "opening-review-1",
      "G is the driveway gate, 12′-0″ × 6′-0″ in the rendered schedule. It has no enclosed building wall host.",
    ),
  ];
  const refreshed = refreshFindings(m);
  assert.equal(modelFindings(refreshed).actions.length, 0);
  refreshed.scheduleEntries![0].operation = "Garage door";
  assert.equal(modelFindings(refreshed).coverage.missing, 1);
  assert(
    modelFindings(refreshed).actions.some((g) =>
      g.issues.some((i) => i.id === "opening-review-1"),
    ),
  );
  assert.equal(
    scheduleScope({ ...gate, operation: "Swing gate", label: "Side gate" }),
    "wall",
  );
  assert.equal(
    scheduleScope({ ...gate, operation: "Shower swing", label: "Type F" }),
    "enclosure",
  );
  assert.equal(
    scheduleScope({
      ...gate,
      operation: "Shower swing",
      label: "Possible wall door",
    }),
    "wall",
  );
});
test("a printed conflict on a withheld outline stays visible in its boundary review", () => {
  const m = sample(),
    label = "Entry",
    id = "room-a";
  const why = "Room crosses the floor boundary or a void.";
  m.unresolvedObservations = [
    {
      label,
      id,
      kind: "room-zone",
      evidence: base.evidence,
      reason: why,
      raw: JSON.stringify({
        label,
        clearWidth: {
          valueMm: 3048,
          estimated: false,
          evidence: base.evidence,
        },
      }),
    },
  ];
  m.issues = [
    issue("rooms-a-1", label + ": " + why),
    issue(
      "rooms-a-2",
      label +
        ": traced width 9.10 ft differs from printed clear width 10.00 ft. Correct walls/room against the source before confirmation.",
      id,
    ),
  ];
  const f = modelFindings(m);
  assert.equal(f.actions[0].key, "task:room-outlines");
  assert.equal(f.actions[0].issues.length, 2);
  assert.deepEqual(
    recordReview(m, f.actions[0].key, ["rooms-a-2"], "guess"),
    m,
  );
  m.unresolvedObservations[0].raw = "{}";
  assert.equal(modelFindings(m).actions.length, 2);
});

test("a printed part can be restored only inside its floor, leaving support and height for review", () => {
  const m = sample(),
    label = "Study — Alcove",
    id = "part";
  const part = {
    label: "Alcove",
    widthMm: 1500,
    depthMm: 1300,
    evidence: base.evidence,
  };
  const raw = { label, levelId: "L", roomId: "S", kind: "ceiling" as const };
  m.roomMeasurements = [
    {
      ...raw,
      label: "Study",
      parts: [part],
      ceilingType: "flat",
      ceilingHeightMm: null,
      heightEstimated: false,
      heightEvidence: [],
      evidence: base.evidence,
      note: "",
      upperLevelId: null,
    },
  ];
  m.unresolvedObservations = [
    {
      id,
      kind: "room-zone",
      label,
      reason: "Room crosses the floor boundary or a void.",
      raw: JSON.stringify(raw),
      evidence: base.evidence,
    },
  ];
  const draft = {
    center: [0, 0] as [number, number],
    width: 1500,
    depth: 1300,
    rotation: 0,
  };
  assert.throws(
    () => addWithheldPart(m, id, { ...draft, center: [2960, 0] }, "Plan"),
    /floor edge/,
  );
  assert.throws(
    () => addWithheldPart(m, id, { ...draft, depth: 1100 }, "Plan"),
    /printed/,
  );
  const next = addWithheldPart(m, id, draft, "Plan");
  assert.equal(next.trussZones?.[0].confirmed, false);
  assert.equal(next.trussZones?.[0].heightUnresolved, true);
  assert.equal(modelTrusses(next).members.length, 0);
  assert.equal(next.unresolvedObservations?.length, 0);
  assert.equal(m.unresolvedObservations?.length, 1);
  assert.throws(() => addWithheldPart(next, id, draft, "Plan"), /source/);
});
