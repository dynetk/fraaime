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
