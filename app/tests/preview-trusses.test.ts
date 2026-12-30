import assert from "node:assert/strict";
import { test } from "node:test";
import { blankModel, ModelSchema } from "../src/lib/model";
import {
  addElement,
  removeElement,
  transformElement,
} from "../src/lib/editing";
import { manualTruss, surfaceTrusses } from "../src/lib/preview-trusses";
import { MOCK_ESTIMATE_SETTINGS } from "../src/lib/estimate-settings";
import { buildEstimate, estimateCsv } from "../src/lib/estimate";
import { currentModelSnapshot } from "../src/lib/model-snapshot";
import { TRUSS_WIDTH, TRUSS_DEPTH, type Member } from "../src/lib/trusses";

function fixture() {
  const first = addElement(blankModel(), "floor", "", 0, 0);
  const second = addElement(first.model, "floor", "", 0, 0);
  const { model } = addElement(second.model, "roof", second.id, 0, 0);
  model.estimate = { ...MOCK_ESTIMATE_SETTINGS, includeFloorFraming: true };
  return model;
}
const bottoms = (members: Member[]) =>
  members.filter((m) => m.role === "bottom chord");

test("upper floors and roofs use unpriced open webs, with the slab and floor elevations preserved", () => {
  const m = fixture();
  const [ground, upper] = m.levels;
  const roof = m.roofs[0];
  m.levels.reverse();
  const floor = surfaceTrusses(m, upper, 406.4);
  const top = surfaceTrusses(m, roof, 406.4);
  assert.deepEqual(surfaceTrusses(m, ground, 406.4), []);
  for (const layout of [floor, top]) {
    assert.deepEqual(
      new Set(layout.map((m) => m.role)),
      new Set(["top chord", "bottom chord", "diagonal", "vertical"]),
    );
    assert.ok(bottoms(layout).length > 1);
  }
  assert.ok(
    floor
      .flatMap((m) => [m.start, m.end])
      .every((p) => p[1] >= ground.height && p[1] <= upper.elevation),
  );
  assert.ok(
    top
      .flatMap((m) => [m.start, m.end])
      .every((p) => p[1] >= upper.elevation + upper.height),
  );
  const estimate = buildEstimate(m);
  const counts = estimate.framingQuantities.previewTrusses;
  assert.equal(counts.floor, bottoms(floor).length);
  assert.equal(counts.roof, bottoms(top).length);
  assert.equal(counts.memberCount, floor.length + top.length);
  assert.equal(estimate.framingQuantities.trussCount, 0);
  assert.ok(estimate.quantities.every((q) => q.kind === "truss"));
  assert.equal(estimate.materials, 0);
  assert.ok(estimate.labor > 0);
  assert.match(estimateCsv(estimate, null, true), /Roof truss previews/);
  const off = buildEstimate(m, {
    ...estimate.settings,
    includeFloorFraming: false,
    includeRoofFraming: false,
  });
  assert.equal(off.quantities.length, 0);
  const framed = buildEstimate(m, {
    ...estimate.settings,
    concreteSlab: false,
  });
  assert.deepEqual(framed.framingQuantities.previewTrusses, counts);
  assert.ok(
    framed.quantities.some(
      (q) => q.kind === "joist" && q.elementId === ground.id,
    ),
  );
});

test("pitched planes follow the roof slope, split around voids, and skip roof decks", () => {
  const m = fixture(),
    roof = m.roofs[0];
  const y = (x: number) => 6000 + x / 4;
  roof.vertices = roof.vertices.map(([x, , z]) => [x, y(x), z]);
  roof.voids = [
    [
      [2000, y(2000), 2000],
      [4000, y(4000), 2000],
      [4000, y(4000), 4000],
      [2000, y(2000), 4000],
    ],
  ];
  const chords = bottoms(surfaceTrusses(m, roof, 406.4));
  assert.ok(chords.length > bottoms(surfaceTrusses(m, roof, 609.6)).length);
  assert.ok(chords.some((m) => m.end[0] === 2000));
  for (const { start: a, end: b } of chords) {
    assert.ok(Math.abs(b[1] - a[1] - (b[0] - a[0]) / 4) < 0.001);
    if (a[2] > 2000 && a[2] < 4000) assert.ok(b[0] <= 2000 || a[0] >= 4000);
  }
  roof.surface = "roof-deck";
  assert.equal(surfaceTrusses(m, roof, 406.4).length, 0);
  assert.equal(buildEstimate(m).framingQuantities.previewTrusses.roof, 0);
});

test("manual truss can be placed, resized, moved, saved, excluded at slab and removed", () => {
  const base = fixture(),
    level = base.levels[0];
  const { model, id } = addElement(base, "truss", level.id, 1450, 3100);
  const c = model.components[0];
  assert.deepEqual(c.center, [1450, 3100]);
  assert.equal(c.elevation, level.height);
  assert.equal(c.depth, TRUSS_WIDTH);
  assert.equal(c.height, TRUSS_DEPTH);
  assert.equal(bottoms(manualTruss(c)).length, 1);
  const changed = transformElement(model, id, {
    dx: 100,
    dy: 50,
    dz: -90,
    sx: 1.5,
    sy: 1,
    sz: 1,
    rotation: Math.PI / 2,
  });
  const saved = ModelSchema.parse(
    JSON.parse(JSON.stringify(currentModelSnapshot(changed))),
  );
  const moved = saved.components[0];
  assert.equal(moved.rotation, 90);
  assert.deepEqual(moved.center, [1550, 3010]);
  assert.equal(moved.elevation, level.height + 50);
  assert.equal(moved.length, c.length * 1.5);
  assert.equal(saved.framingQuantities?.previewTrusses?.manual, 1);
  assert.ok(
    buildEstimate(saved).quantities.some(
      (q) => q.elementId === id && q.role === "diagonal",
    ),
  );
  moved.elevation = 0;
  assert.equal(buildEstimate(saved).framingQuantities.previewTrusses.manual, 0);
  saved.estimate!.concreteSlab = false;
  assert.equal(buildEstimate(saved).framingQuantities.previewTrusses.manual, 1);
  assert.equal(
    buildEstimate(removeElement(saved, id)).framingQuantities.previewTrusses
      .manual,
    0,
  );
});

test("one equivalent manual truss replaces a preview station", () => {
  const m = fixture(),
    roof = m.roofs[0];
  const before = buildEstimate(m);
  const { model } = addElement(m, "truss", roof.levelId, TRUSS_WIDTH / 2, 3048);
  Object.assign(model.components[0], { rotation: 90, length: 6096 });
  const after = buildEstimate(model);
  assert.equal(
    after.framingQuantities.previewTrusses.roof,
    before.framingQuantities.previewTrusses.roof - 1,
  );
  assert.equal(after.framingQuantities.previewTrusses.manual, 1);
  assert.equal(
    after.framingQuantities.previewTrusses.linearFeet,
    before.framingQuantities.previewTrusses.linearFeet,
  );
});
