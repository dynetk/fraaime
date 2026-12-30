import assert from "node:assert/strict";
import { test } from "node:test";
import { addElement, transformElement } from "../src/lib/editing";
import { blankModel, ModelSchema } from "../src/lib/model";
import { roofOpenings } from "../src/lib/roof-openings";
import { matchSkylights, resolveSkylights } from "../src/lib/skylight-matching";
import type { PageEvidence, Sheet } from "../src/lib/worker";

function label(text: string, x: number) {
  return { text, region: [x - 0.006, 0.497, x + 0.006, 0.503] };
}

function fixture() {
  const first = addElement(blankModel(), "floor", "", 0, 0);
  const { model } = addElement(first.model, "roof", first.id, 0, 0);
  const roof = model.roofs[0];
  const source = {
    planId: "plan",
    page: 9,
    sheet: "A2.10",
    region: [0.2, 0.2, 0.8, 0.8],
    note: "Roof",
  };
  roof.vertices = [
    [0, 3000, 0],
    [6000, 3000, 0],
    [6000, 3000, 6000],
    [0, 3000, 6000],
  ];
  roof.voids = [1800, 2450].map((x) => [
    [x - 300, 3000, 2400],
    [x + 300, 3000, 2400],
    [x + 300, 3000, 3600],
    [x - 300, 3000, 3600],
  ]);
  roof.evidence = [source];
  model.scheduleEntries = ["SK.I", "SK.H"].map((tag) => ({
    id: tag,
    label: "Type C skylight",
    kind: "window",
    operation: tag === "SK.H" ? "fixed" : "operable",
    tag,
    tagRole: "instance",
    width: 600,
    height: 1200,
    quantity: null,
    sill: null,
    inferred: true,
    evidence: [{ ...source, page: 6, sheet: "A1" }],
  }));
  const page: PageEvidence = {
    page: 9,
    width: 1000,
    height: 1000,
    rotation: 0,
    coordinateSpace: "displayed-crop-points",
    text: "ROOF PLAN",
    images: [],
    lines: [],
    drawingGeometry: {
      version: 1,
      marks: [],
      runs: [
        [0, 200, 200, 800, 1],
        [0, 800, 200, 800, 1],
        [1, 200, 200, 800, 1],
        [1, 800, 200, 800, 1],
      ],
    },
    skylightTags: [label("SK.I", 0.454), label("SK.H", 0.39)],
  };
  const matches = () =>
    matchSkylights(model, "plan", [page]).map((c) => c.match);
  return { model, roof, page, matches };
}

test("identical dimensions resolve by position and persist across reordering and roof transforms", () => {
  const { model, roof, page, matches } = fixture();
  roof.skylightMatches = matches();
  assert.deepEqual(
    roof.skylightMatches.map((m) => m.tag),
    ["SK.H", "SK.I"],
  );
  assert.deepEqual(
    roof.skylightMatches[0].evidence.region,
    page.skylightTags![1].region,
  );
  roof.voids!.reverse();
  const moved = transformElement(
    ModelSchema.parse(JSON.parse(JSON.stringify(model))),
    roof.id,
    { dx: 50, dy: 0, dz: 70, sx: 1, sy: 1, sz: 1, rotation: Math.PI / 3 },
  );
  const openings = () => roofOpenings(moved, moved.roofs[0]);
  assert.deepEqual(
    openings().map((o) => o.label),
    ["SK.I · operable skylight", "SK.H · fixed skylight"],
  );
  moved.scheduleEntries![0].width = 1000;
  assert.equal(openings()[0].match, undefined);
  assert.equal(openings()[1].match?.tag, "SK.H");
});

test("a missing, repeated, distant or equidistant word never forces a same-size assignment", () => {
  const { page, matches } = fixture();
  page.skylightTags = [label("SK.H", 0.38)];
  assert.deepEqual(
    matches().map((m) => m.tag),
    ["SK.H"],
  );
  page.skylightTags.push(label("SK.H", 0.445));
  assert.deepEqual(matches(), []);
  page.skylightTags = [label("SK.H", 0.4125)];
  assert.deepEqual(matches(), []);
  page.skylightTags = [label("SK.I", 0.53)];
  assert.deepEqual(matches(), []);
  page.skylightTags = [label("SK.H", 0.38), label("SK.I", 0.382)];
  assert.deepEqual(matches(), []);
});

test("requires the same source plan, a unique instance row, fitting dimensions and no courtyard below", () => {
  const { model, roof, matches } = fixture();
  const [i, h] = model.scheduleEntries!;
  i.evidence[0].planId = "another";
  h.tagRole = "type";
  assert.deepEqual(matches(), []);
  h.tagRole = "instance";
  i.evidence[0].planId = "plan";
  i.height = 1500;
  model.levels[0].voids = [roofOpenings(model, roof)[0].ring];
  assert.deepEqual(matches(), []);
  model.levels[0].voids = [];
  model.scheduleEntries!.push({ ...h, id: "duplicate" });
  assert.deepEqual(matches(), []);
});

test("rejects unregistered or distorted drawings and conflicting sheets", () => {
  const { model, roof, page, matches } = fixture();
  roof.evidence.push({ ...roof.evidence[0], page: 10 });
  assert.deepEqual(
    matchSkylights(model, "plan", [page, { ...page, page: 10 }]),
    [],
  );
  page.rotation = 90;
  assert.deepEqual(matches(), []);
  page.rotation = 0;
  roof.evidence[0].region = [0.2, 0.2, 0.8, 0.9];
  assert.deepEqual(matches(), []);
  roof.evidence[0].region = [0.2, 0.2, 0.8, 0.8];
  page.drawingGeometry!.runs.pop();
  assert.deepEqual(matches(), []);
  page.drawingGeometry = null;
  assert.deepEqual(matches(), []);
});

test("reads referenced roof plans only and skips cached matches", async () => {
  const { model, roof, page } = fixture();
  const sheet: Sheet = {
    page: 9,
    sheet: "A2.10",
    text: "ROOF PLAN",
    width: 1000,
    height: 1000,
    rotation: 0,
    scanned: false,
    kind: "roof-plan",
    revision: "",
  };
  const plans = [
    {
      id: "plan",
      manifest: {
        pageCount: 10,
        sha256: "",
        warnings: [],
        sheets: [sheet, { ...sheet, page: 10 }],
      },
    },
  ];
  let reads = 0;
  const run = () =>
    resolveSkylights(model, plans, async (id, n, _, mode) => {
      reads++;
      assert.deepEqual([id, n, mode], ["plan", 9, "skylights"]);
      return page;
    });
  sheet.review = { decision: "exclude", reason: "", by: "", at: "" };
  assert.deepEqual(await run(), []);
  delete sheet.review;
  sheet.text = "WINDOW SCHEDULE";
  sheet.kind = "schedule";
  assert.deepEqual(await run(), []);
  assert.equal(reads, 0);
  sheet.text = "ROOF PLAN";
  const [link] = await run();
  assert.equal(link.roofId, roof.id);
  assert.equal(link.matches.length, 2);
  roof.skylightMatches = link.matches;
  assert.deepEqual(await run(), []);
  assert.equal(reads, 1);
});
