import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  addElement,
  removeElement,
  transformElement,
} from "../src/lib/editing";
import { blankModel, ModelSchema } from "../src/lib/model";
import { drawModel, disposeModel } from "../src/lib/model-scene";
import { resolveRoofEvidence } from "../src/lib/roof-evidence";
import { roofFeatureItems } from "../src/lib/roof-features";
import { buildEstimate } from "../src/lib/estimate";
import type { Sheet, PageEvidence } from "../src/lib/worker";

function fixture() {
  const level = addElement(blankModel(), "floor", "", 0, 0);
  const { model } = addElement(level.model, "roof", level.id, 0, 0);
  const roof = model.roofs[0];
  roof.vertices = [
    [0, 3000, 0],
    [6000, 3000, 0],
    [6000, 3000, 6000],
    [0, 3000, 6000],
  ];
  roof.voids = [
    [
      [2500, 3000, 2500],
      [3500, 3000, 2500],
      [3500, 3000, 3500],
      [2500, 3000, 3500],
    ],
  ];
  roof.evidence = [
    {
      planId: "p",
      page: 2,
      sheet: "R1",
      note: "roof",
      region: [0.2, 0.2, 0.8, 0.8],
    },
  ];
  const page: PageEvidence = {
    page: 2,
    width: 1000,
    height: 1000,
    rotation: 0,
    coordinateSpace: "displayed-crop-points",
    text: "ROOF PLAN",
    lines: [],
    images: [],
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
    roofMarks: [
      { kind: "drain", region: [0.29, 0.29, 0.31, 0.31] },
      { kind: "drain", region: [0.49, 0.49, 0.51, 0.51] },
      { kind: "drain", region: [0.89, 0.89, 0.91, 0.91] },
      { kind: "overhang", region: [0.75, 0.5, 0.78, 0.53], inches: 48 },
    ],
  };
  const sheet: Sheet = {
    page: 2,
    width: 1000,
    height: 1000,
    rotation: 0,
    kind: "roof-plan",
    sheet: "R1",
    text: "ROOF PLAN",
    revision: "",
    scanned: false,
  };
  const sheets = [
    sheet,
    {
      ...sheet,
      page: 3,
      text: 'LONG SECTIONS\n6" PARAPET\nFOR CHIMNEY',
      sheet: "S1",
    },
    { ...sheet, page: 4, text: "ELEVATIONS\nFOR CHIMNEY", sheet: "E1" },
    { ...sheet, page: 5, text: "WINDOW SCHEDULE\nCHIMNEY" },
  ];
  const manifest = { sha256: "", pageCount: 5, sheets, warnings: [] };
  const reads: number[] = [];
  const run = () =>
    resolveRoofEvidence(
      model,
      [
        { id: "p", manifest },
        { id: "unrelated", manifest },
      ],
      async (id, n, _, mode) => {
        reads.push(n);
        assert.deepEqual([id, mode], ["p", "roof"]);
        if (n === 2) return page;
        const roofMarks: PageEvidence["roofMarks"] = [
          { kind: "chimney", region: [0.35, 0.3, 0.37, 0.31] },
        ];
        if (n === 3)
          roofMarks.push({
            kind: "parapet",
            region: [0.5, 0.5, 0.53, 0.52],
            inches: 6,
          });
        return { ...page, page: n, roofMarks };
      },
    );
  return { model, roof, run, reads, page, sheets };
}

test("locates roof symbols only on solid roof, groups section references and preserves the estimate", async () => {
  const { model, run, reads, roof } = fixture();
  const original = structuredClone(model);
  const { features, links } = await run();
  assert.deepEqual(reads, [2, 3, 4]);
  assert.deepEqual(links, []);
  assert.deepEqual(model, original);
  assert.deepEqual(
    features.map((f) => [f.kind, f.inches, f.evidence.length, !!f.location]),
    [
      ["drain", undefined, 1, true],
      ["overhang", 48, 1, true],
      ["chimney", undefined, 2, false],
      ["parapet", 6, 1, false],
    ],
  );
  const center = features[0].location!.center;
  assert.ok(Math.hypot(center[0] - 1000, center[1] - 1000) < 0.001);
  model.roofFeatures = features;
  const saved = ModelSchema.parse(JSON.parse(JSON.stringify(model)));
  assert.deepEqual(saved.roofFeatures, features);
  assert.deepEqual(
    buildEstimate(saved).quantities,
    buildEstimate(original).quantities,
  );
  const moved = transformElement(saved, roof.id, {
    dx: 75,
    dy: 0,
    dz: 0,
    rotation: Math.PI,
    sx: 1,
    sy: 1,
    sz: 1,
  });
  const [x, z] = moved.roofFeatures![0].location!.center;
  assert.ok(Math.hypot(x - 5075, z - 5000) < 0.001);
  assert.deepEqual(removeElement(moved, roof.id).roofFeatures, []);
  assert.deepEqual((await run()).features, []);
  assert.deepEqual(reads, [2, 3, 4]);
});

test("conflicting roof projections, invalid bounds, excluded sheets and unregistered drawings do not produce markers", async () => {
  const { page, roof, model, sheets, run, reads } = fixture();
  sheets[1].review = { decision: "exclude", reason: "", by: "", at: "" };
  model.roofs.push({ ...roof, id: "other" });
  const { features } = await run();
  assert.deepEqual(reads, [2, 4]);
  assert.deepEqual(
    features.map((f) => f.kind),
    ["overhang", "chimney"],
  );
  assert.ok(features.every((f) => !f.location));
  model.roofs.pop();
  page.drawingGeometry = null;
  assert.ok((await run()).features.every((f) => !f.location));
  page.roofMarks = [{ kind: "drain-note", region: [-1, 0.2, 0.5, 0.6] }];
  assert.deepEqual(
    (await run()).features.map((f) => f.kind),
    ["chimney"],
  );
});

test("interactive roof markers can be picked but never export as members", async () => {
  const { model, roof, run } = fixture();
  model.roofFeatures = (await run()).features;
  const [drain] = roofFeatureItems(model);
  for (const openingGuides of [true, false]) {
    const root = new THREE.Group(),
      objects = new Map<string, THREE.Group>();
    drawModel(root, objects, {
      model,
      selected: drain.id,
      levelId: "",
      roofVisible: true,
      openingGuides,
      framing: true,
      spacing: 406.4,
    });
    root.updateMatrixWorld(true);
    const hits = new THREE.Raycaster(
      new THREE.Vector3(1, 10, 1),
      new THREE.Vector3(0, -1, 0),
    ).intersectObject(objects.get(roof.id)!, true);
    assert.equal(
      hits[0]?.object.userData.elementId === drain.id,
      openingGuides,
    );
    assert.equal(objects.has(drain.id), false);
    disposeModel(root);
  }
});
