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
import { exportParts } from "../src/lib/exports/geometry";
import {
  alignPlans,
  reconstructRoof,
  type Drawing,
} from "../src/lib/roof-reconstruction";
import {
  roofFeatureItems,
  type RoofFeature,
  crossesChimney,
  parapetOutlines,
} from "../src/lib/roof-features";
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
        assert.deepEqual([id, mode], ["p", n === 2 ? "profile" : "roof"]);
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
  // A legacy drawing-only record can be upgraded with newer PDF evidence.
  assert.deepEqual(reads, [2, 3, 4, 2, 3, 4]);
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

// Four independent views, all in displayed PDF points. The plan scale is
// 10 mm/pt, the section and elevation are at 1 in/pt.
function profileFixture() {
  const { model, roof, page, reads, run } = fixture();
  for (const v of roof.vertices) v[1] = 3048;
  roof.voids = [];
  const region = (x: number, y: number) =>
    [x - 2, y - 2, x + 2, y + 2].map((v) => v / 1000);
  const grids = [0, 1].flatMap((axis) =>
    [200, 500, 800].map((at, i) => ({ name: String(i), axis, at })),
  );
  const spots = [1320, 1320, 1326, 1328].map((inches, i) => ({
    inches,
    region: region(350 + i * 30, 250),
    anchor: i === 3 ? [440, 200] : undefined,
  }));
  page.roofProfile = { grids, spots, fireplaces: [] };
  const width = { axis: 0 as const, inches: 60, region: region(400, 370) };
  page.drawingGeometry!.marks = [width];
  page.drawingGeometry!.runs.push(
    [0, 370, 324, 476, 0.25],
    [1, 324, 370, 430, 1],
    [1, 476, 370, 430, 1],
    [0, 214, 200, 800, 1],
    [1, 786, 200, 800, 1],
  );
  const floor: PageEvidence = {
    ...page,
    page: 1,
    roofProfile: {
      grids: structuredClone(grids),
      spots: [],
      fireplaces: [region(400, 400)],
    },
    drawingGeometry: { version: 1, runs: [], marks: [width] },
  };
  const text = `T.O. ROOF F.F.
110' - 8"
T.O. FIRST FLOOR F.F.
100' - 0"`;
  const section: PageEvidence = {
    ...page,
    page: 3,
    text,
    drawingGeometry: {
      version: 1,
      marks: [{ axis: 1, inches: 36, region: region(500, 418) }],
      runs: [
        [1, 500, 400, 436, 0.2],
        [1, 460, 400, 560, 1],
        [1, 484, 400, 560, 1],
      ],
    },
  };
  const elevation = structuredClone(section);
  elevation.page = 4;
  elevation.drawingGeometry!.marks.push({ ...width, region: region(460, 390) });
  elevation.drawingGeometry!.runs.push([0, 390, 430, 490, 0.2]);
  const drawings: Drawing[] = [
    { page: floor, kind: "floor-plan", sheet: "F" },
    { page, kind: "roof-plan", sheet: "R" },
    { page: section, kind: "section", sheet: "S" },
    { page: elevation, kind: "elevation", sheet: "E" },
  ];
  const refs = [3, 4].map((n) => ({
    ...roof.evidence[0],
    page: n,
    region: region(535, 410),
  }));
  const build = () => {
    const features: RoofFeature[] = [
      { kind: "chimney", evidence: refs },
      { kind: "parapet", inches: 6, evidence: [refs[0]] },
    ];
    reconstructRoof(model, "p", drawings, features);
    return features;
  };
  return { model, roof, run, reads, floor, page, section, elevation, build };
}

test("corroborates the chimney, edge heights and miter from four views and retains edits", async () => {
  const { build, model, roof, run, reads } = profileFixture();
  const before = buildEstimate(model);
  const features = build();
  const [chimney, front, side] = features;
  assert.equal(features.length, 3);
  assert.deepEqual(chimney.location?.center.map(Math.round), [2000, 2000]);
  const s = chimney.solid;
  assert.ok(s?.type === "chimney");
  assert.equal(s.width, 1524);
  assert.ok(Math.abs(s.depth - 600) < 2);
  assert.ok(Math.abs(s.rise + s.referenceOffset - 1117.6) < 0.01);
  assert.deepEqual(
    chimney.evidence.map((e) => e.page),
    [2, 1, 3, 4],
  );
  assert.ok(front.solid?.type === "parapet" && side.solid?.type === "parapet");
  assert.equal(front.solid.basis, "spot");
  assert.equal(front.solid.height, 8 * 25.4);
  assert.equal(side.solid.basis, "section");
  assert.equal(side.solid.height, 6 * 25.4);
  const [a] = parapetOutlines(roof, front.solid, features, []);
  const [b] = parapetOutlines(roof, side.solid, features, []);
  assert.deepEqual(a[2], b[3]);
  assert.deepEqual(a[2], [5860, 140]);
  const spans = parapetOutlines(roof, front.solid, features, [
    [
      [1500, 100],
      [1700, 100],
      [1700, 200],
      [1500, 200],
    ],
  ]);
  assert.equal(spans.length, 2);
  assert.equal(spans[0][1][0], 1500);
  assert.equal(spans[1][0][0], 1700);
  model.roofFeatures = features;
  assert.deepEqual(buildEstimate(model).quantities, before.quantities);
  assert.deepEqual((await run()).features, []);
  assert.deepEqual(reads, []);
  for (const framing of [false, true]) {
    const parts = exportParts(model, framing);
    assert.equal(parts.filter((p) => p.category === "Parapet").length, 2);
    const stack = parts.find((p) => p.category === "Chimney")!;
    assert.equal(Math.min(...stack.points.map((p) => p[2])), 0);
    assert.equal(Math.max(...stack.points.map((p) => p[2])), 4165.6);
    const surface = parts.find(
      (p) => p.category === (framing ? "Roof framing" : "Roof"),
    )!;
    assert.ok(
      Math.abs(Math.max(...surface.points.map((p) => p[2])) - 3048) < 1,
    );
  }
  const moved = transformElement(model, roof.id, {
    dx: 0,
    dy: 0,
    dz: 0,
    rotation: Math.PI / 2,
    sx: 1,
    sy: 1,
    sz: 1,
  });
  const rotated = moved.roofFeatures![0];
  assert.ok(rotated.solid?.type === "chimney");
  assert.equal(rotated.solid.angle, Math.PI / 2);
  assert.ok(
    crossesChimney(
      rotated.location!.center,
      rotated.solid,
      [0, 0, 2500],
      [6000, 0, 2500],
    ),
  );
  assert.ok(
    !crossesChimney(
      rotated.location!.center,
      rotated.solid,
      [0, 0, 3000],
      [6000, 0, 3000],
    ),
  );
  chimney.hidden = true;
  assert.ok(!exportParts(model, false).some((p) => p.category === "Chimney"));
  assert.deepEqual(removeElement(model, roof.id).roofFeatures, []);
});

test("ambiguous grids, inconsistent heights, missing plan evidence and shallow sections retain drawing notes", () => {
  const { floor, page, section, elevation, build } = profileFixture();
  const ties = floor.roofProfile!.grids;
  assert.deepEqual(alignPlans(floor, page)?.([400, 400]), [400, 400]);
  ties[1].at += 10;
  assert.equal(alignPlans(floor, page), undefined);
  assert.equal(build()[0].solid, undefined);
  ties[1].at -= 10;
  section.drawingGeometry!.runs[2][1] -= 12;
  assert.equal(build()[0].solid, undefined);
  section.drawingGeometry!.runs[2][1] += 12;
  elevation.drawingGeometry!.marks[0].inches = 35;
  assert.equal(build()[0].solid, undefined);
  elevation.drawingGeometry!.marks[0].inches = 36;
  floor.roofProfile!.fireplaces.push(floor.roofProfile!.fireplaces[0]);
  assert.equal(build()[0].solid, undefined);
  elevation.text = elevation.text.replace("110", "111");
  assert.ok(build().every((f) => !f.solid));
  elevation.text = section.text;
  page.roofProfile = null;
  assert.ok(build().every((f) => !f.solid));
});

test("different elevations on one run preserve both references and flag the nominal height", () => {
  const { page, build } = profileFixture();
  page.roofProfile!.spots[2].anchor = [300, 200];
  const wall = build()[1];
  assert.ok(wall.solid?.type === "parapet");
  assert.equal(wall.solid.basis, "conflict");
  assert.equal(wall.solid.height, 6 * 25.4);
  assert.deepEqual(
    wall.evidence.slice(1, 3).map((e) => e.region),
    page.roofProfile!.spots.slice(2).map((s) => s.region),
  );
});

test("courtyard runs extend onto the roof regardless of winding and never enter the opening", () => {
  const { roof } = fixture();
  for (const ring of [roof.voids![0], roof.voids![0].toReversed()]) {
    roof.voids = [ring];
    const [outline] = parapetOutlines(
      roof,
      {
        type: "parapet",
        ring: 1,
        edge: 0,
        height: 150,
        thickness: 125,
        basis: "section",
      },
      [],
      [],
    );
    assert.ok(outline.every(([, z]) => z <= 2500 || z >= 3500));
    assert.equal(Math.abs(outline[0][1] - outline[3][1]), 125);
  }
});
