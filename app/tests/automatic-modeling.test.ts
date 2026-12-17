import test from "node:test";
import assert from "node:assert/strict";
import { blankModel, ModelSchema } from "../src/lib/model";
import { modelFindings, refreshFindings } from "../src/lib/model-findings";
import {
  alternativeOpeningHost,
  snapWallJunction,
} from "../src/lib/automatic-geometry";
import {
  acceptRepair,
  restrictRepairDraft,
  repairableOpenings,
} from "../src/lib/focused-repair";
import { ShellDetailDraft } from "../src/lib/shell-detail";
import { selectStageEvidence } from "../src/lib/stage-evidence";
import type { ShellDraftData } from "../src/lib/shell";
import type { PageEvidence } from "../src/lib/worker";
import { ProcessingTrace } from "../src/lib/processing-metrics";
import {
  assembleStoredResults,
  type ShellResult,
} from "../src/lib/shell-results";

const evidence = [
  { planId: "p", page: 1, sheet: "A1", region: [0, 0, 1, 1], note: "Source" },
];
const wall = (id: string, start: number[], end: number[]) => ({
  id,
  start,
  end,
  levelId: "L1",
  label: id,
  height: 3000,
  thickness: 100,
  inferred: true,
  evidence,
});
const issue = (id: string, message: string) => ({
  id,
  message,
  elementId: null,
  severity: "warning" as const,
  resolved: false,
  resolution: "",
});
test("shared assumptions retain exceptions, unknown findings, and complete audit records", () => {
  const model = blankModel();
  model.issues = [
    issue("a", "D1: threshold/sill is provisional (0 mm). Floor-level door."),
    issue("b", "D2: threshold/sill is provisional (0 mm). Floor-level door."),
    issue(
      "exception",
      "D3: threshold/sill is provisional (0 mm). Conflicts with landing.",
    ),
    issue("unknown", "Unrecognized source concern"),
    {
      ...issue("error", "D4: threshold/sill is provisional (0 mm)."),
      severity: "error",
    },
  ];
  const updated = ModelSchema.parse(refreshFindings(model));
  assert.equal(updated.issues.length, 5);
  assert(updated.issues.every((i) => !i.resolved));
  assert.equal(modelFindings(updated).assumptions.length, 1);
  assert.equal(modelFindings(updated).assumptions[0].issues.length, 2);
  assert.equal(modelFindings(updated).actions.length, 3);
});
test("superseded validation reappears if geometry becomes invalid again", () => {
  const m = blankModel();
  m.issues = [
    {
      ...issue("validation-0", "Wall is shorter than 10 mm."),
      elementId: "w",
      severity: "error",
    },
  ];
  const refreshed = refreshFindings(m);
  assert.equal(modelFindings(refreshed).actions.length, 0);
  refreshed.walls.push(wall("w", [0, 0], [1, 0]));
  assert(
    modelFindings(refreshed).actions.some(
      (a) => a.title === "Wall is shorter than 10 mm.",
    ),
  );
});
test("unresolved observations and unknown room heights are never hidden by resolving notes", () => {
  const m = blankModel();
  m.unresolvedObservations = [
    {
      id: "o",
      label: "Missing window",
      kind: "opening",
      reason: "No host",
      evidence,
      raw: "{}",
    },
  ];
  m.issues = [{ ...issue("old", "Missing window: No host"), resolved: true }];
  assert.equal(modelFindings(m).actions.length, 1);
  assert.equal(modelFindings(m).observations.length, 1);
});
test("automatic host repair requires one same-level parallel source-backed collision-free wall", () => {
  const m = blankModel();
  const wrong = wall("wrong", [0, 500], [5000, 500]),
    right = wall("right", [0, 0], [5000, 0]);
  m.walls = [wrong, right];
  assert.equal(
    alternativeOpeningHost(m, wrong, [2000, 0], 900, 2100, 0, 1)?.id,
    "right",
  );
  m.walls.push(wall("ambiguous", [0, 20], [5000, 20]));
  assert.equal(
    alternativeOpeningHost(m, wrong, [2000, 0], 900, 2100, 0, 1),
    undefined,
  );
  m.walls.pop();
  m.openings = [
    {
      id: "existing",
      label: "D1",
      tag: "D1",
      kind: "door",
      wallId: "right",
      levelId: "L1",
      offset: 1600,
      width: 900,
      height: 2100,
      sill: 0,
      operation: "",
      inferred: true,
      evidence,
    },
  ];
  assert.equal(
    alternativeOpeningHost(m, wrong, [2000, 0], 900, 2100, 0, 1),
    undefined,
  );
  m.openings = [];
  right.levelId = "L2";
  assert.equal(
    alternativeOpeningHost(m, wrong, [2000, 0], 900, 2100, 0, 1),
    undefined,
  );
});
test("junction correction closes tiny gaps without bridging doorways or ambiguous corners", () => {
  const m = blankModel();
  m.walls = [wall("w", [0, 0], [5000, 0])];
  assert.deepEqual(snapWallJunction([2000, 20], m, "L1"), [2000, 0]);
  assert.deepEqual(snapWallJunction([2000, 800], m, "L1"), [2000, 800]);
  m.walls.push(wall("parallel", [0, 40], [5000, 40]));
  assert.deepEqual(snapWallJunction([2000, 20], m, "L1"), [2000, 20]);
});
test("repair guard preserves existing openings even when inferred and rejects shell changes", () => {
  const m = blankModel();
  m.walls = [wall("w", [0, 0], [5000, 0])];
  const altered = structuredClone(m);
  altered.walls[0].end = [4000, 0];
  assert.equal(acceptRepair(m, altered), m);
  m.openings = [
    {
      id: "o",
      label: "D1",
      tag: "D1",
      kind: "door",
      wallId: "w",
      levelId: "L1",
      offset: 1000,
      width: 900,
      height: 2100,
      sill: 0,
      operation: "",
      inferred: true,
      evidence,
    },
  ];
  const moved = structuredClone(m);
  moved.openings[0].offset = 1100;
  assert.equal(acceptRepair(m, moved), m);
  const injected = ShellDetailDraft.parse({
    version: 1,
    wallTypes: [],
    partitions: [],
    openings: [],
    roofs: [],
    issues: [],
  });
  assert.deepEqual(restrictRepairDraft(injected, m, []).openings, []);
  assert.deepEqual(repairableOpenings(m), []);
});
test("stage selection preserves citations, ceiling plans, unknown kinds, and explicit dependencies", () => {
  const pages = [1, 2, 3, 4].map((page) => ({
    page,
    text: "",
    images: [],
  })) as unknown as PageEvidence[];
  const draft = {
    levels: [{ planPage: 1 }],
    sheets: [
      { page: 1, kind: "floor-plan", sheet: "A1" },
      { page: 2, kind: "section", sheet: "A2" },
      { page: 3, kind: "roof-plan", sheet: "A3" },
      { page: 4, kind: "schedule", sheet: "A4" },
    ],
  } as ShellDraftData;
  const m = blankModel();
  assert.deepEqual(
    selectStageEvidence(pages, draft, m, "openings").map((p) => p.page),
    [1, 2, 4],
  );
  pages[0].text = "See sheet A3";
  assert.equal(selectStageEvidence(pages, draft, m, "openings").length, 4);
  pages[0].text = "See sheet A99";
  assert.equal(selectStageEvidence(pages, draft, m, "openings"), pages);
  pages[0].text = "";
  draft.sheets[2].kind = "other";
  assert.equal(selectStageEvidence(pages, draft, m, "openings"), pages);
});
test("processing metrics record failures as well as completed operations", async () => {
  const t = new ProcessingTrace();
  assert.equal(await t.measure("render", async () => 3, 1), 3);
  await assert.rejects(
    t.measure("ocr", async () => {
      throw Error("failure");
    }),
  );
  assert.deepEqual(
    t.metrics.map((m) => m.status),
    ["complete", "failed"],
  );
  assert(t.metrics.every((m) => m.durationMs >= 0));
});

test("focused repair is restricted to exact rejected instances, retains dimensions and ignores injected wall edits", () => {
  const m = blankModel();
  const dim = (valueMm: number) => ({ valueMm, estimated: false, evidence });
  const raw = {
    id: "rejected",
    label: "Window",
    tag: "W1",
    kind: "window",
    wallId: "w",
    center: [0.5, 0.5],
    replacesOpeningId: null,
    width: dim(900),
    height: dim(1200),
    sill: dim(900),
    evidence,
  };
  m.unresolvedObservations = [
    {
      id: "detail-rejected",
      kind: "opening",
      label: "Window",
      reason:
        "Opening is off its wall, overlaps another opening or extends past a jamb.",
      raw: JSON.stringify(raw),
      evidence,
    },
  ];
  const draft = ShellDetailDraft.parse({
    version: 1,
    wallTypes: [],
    partitions: [],
    roofs: [],
    issues: [],
    wallRemovals: [{ wallId: "w", reason: "Injected", evidence }],
    openings: [
      raw,
      { ...raw, id: "invented-same-tag" },
      { ...raw, width: dim(600) },
    ],
  });
  const filtered = restrictRepairDraft(draft, m, ["detail-rejected"]);
  assert.equal(filtered.openings.length, 1);
  assert.equal(filtered.openings[0].width.valueMm, 900);
  assert.deepEqual(filtered.wallRemovals, []);
  const wrongOnly = { ...draft, openings: [draft.openings[2]] };
  assert.equal(
    restrictRepairDraft(wrongOnly, m, ["detail-rejected"]).openings.length,
    0,
  );
  assert.deepEqual(
    restrictRepairDraft(draft, m, ["another-instance"]).openings,
    [],
  );
});

test("final assembly uses the completed repair without dropping room extraction", () => {
  const model = blankModel("With rooms");
  const shell: ShellResult = {
    kind: "project-shell",
    model,
    sourcePages: [1, 2],
    draft: {
      version: 1,
      datum: "zero",
      sheets: [],
      levels: [],
      openings: [],
      roofs: [],
      scheduleEntries: [],
      issues: [],
    },
    roomsRequested: true,
    openingsRequested: true,
  };
  const detail = ShellDetailDraft.parse({
    version: 1,
    wallTypes: [],
    partitions: [],
    roofs: [],
    openings: [],
    issues: [],
  });
  const repaired = {
    ...shell,
    model: { ...model, name: "Repaired with rooms" },
    repairComplete: true,
    roomsComplete: true,
  };
  const rows = [
    { page: 0, result: shell },
    { page: -1, result: { ...shell, detailDraft: detail } },
    { page: -2, result: { ...shell, openingsComplete: true } },
    { page: -3, result: { ...shell, roomsComplete: true } },
    { page: -4, result: repaired },
  ];
  assert.equal(
    assembleStoredResults(rows, "test", "p", [1, 2]).name,
    "Repaired with rooms",
  );
  assert.throws(
    () =>
      assembleStoredResults(
        rows.filter((r) => r.page !== -2),
        "test",
        "p",
        [1, 2],
      ),
    /invalid extraction checkpoints/,
  );
});
