import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { addElement, transformElement } from "../src/lib/editing";
import { blankModel } from "../src/lib/model";
import { roofOpenings } from "../src/lib/roof-openings";
import { drawModel, disposeModel } from "../src/lib/model-scene";
import { surfaceTrusses } from "../src/lib/preview-trusses";
import { TRUSS_WIDTH } from "../src/lib/trusses";
import { buildEstimate } from "../src/lib/estimate";

function fixture() {
  const first = addElement(blankModel(), "floor", "", 0, 0);
  const { model } = addElement(first.model, "roof", first.id, 0, 0);
  const roof = model.roofs[0];
  const y = roof.vertices[0][1];
  roof.voids = [
    [
      [880, y, 1500],
      [1490, y, 1500],
      [1490, y, 2700],
      [880, y, 2700],
    ],
  ];
  model.scheduleEntries = ["SK.A", "SK.B"].map((tag) => ({
    id: tag,
    label: "Type C skylight",
    kind: "window",
    operation: "fixed",
    tag,
    tagRole: "instance",
    width: 609.6,
    height: 1202,
    quantity: null,
    sill: null,
    inferred: true,
    evidence: [],
  }));
  return { model, roof };
}

test("a side face clips a void even when its centerline and opposite face miss it", () => {
  const { model, roof } = fixture();
  model.scheduleEntries = [];
  const station = TRUSS_WIDTH / 2 + 2 * 406.4;
  assert.ok(station < 880 && station + TRUSS_WIDTH / 2 > 880);
  const segments = () =>
    surfaceTrusses(model, roof, 406.4)
      .filter(
        (m) =>
          m.role === "bottom chord" && Math.abs(m.start[0] - station) < 0.01,
      )
      .map((m) => [Math.round(m.start[2]), Math.round(m.end[2])]);
  assert.deepEqual(segments(), [
    [0, 1500],
    [2700, 6096],
  ]);
  // A concave opening intersects the same truss twice, leaving a valid span in between.
  roof.voids = [
    [
      [870, 0, 1500],
      [1200, 0, 1500],
      [1200, 0, 2700],
      [870, 0, 2700],
      [870, 0, 2400],
      [1000, 0, 2400],
      [1000, 0, 1800],
      [870, 0, 1800],
    ],
  ];
  assert.deepEqual(segments(), [
    [0, 1500],
    [1800, 2400],
    [2700, 6096],
  ]);
});

test("skylight size matches survive rotation and retain ambiguous tags without treating courtyards or wall windows as skylights", () => {
  const { model, roof } = fixture();
  const [opening] = roofOpenings(model, roof);
  assert.deepEqual(opening.tags, ["SK.A", "SK.B"]);
  const rotated = transformElement(model, roof.id, {
    dx: 50,
    dy: 0,
    dz: 70,
    sx: 1,
    sy: 1,
    sz: 1,
    rotation: Math.PI / 5,
  });
  const [after] = roofOpenings(rotated, rotated.roofs[0]);
  assert.equal(after.id, opening.id);
  assert.deepEqual(after.tags, opening.tags);
  model.levels[0].voids = [opening.ring.map(([x, z]) => [x, z])];
  assert.equal(roofOpenings(model, roof)[0].skylight, false);
  model.levels[0].voids = [];
  for (const row of model.scheduleEntries!)
    row.label = "Wall window beside skylight";
  assert.equal(roofOpenings(model, roof)[0].skylight, false);
  roof.surface = "roof-deck";
  assert.deepEqual(roofOpenings(model, roof), []);
});

test("framing meets the outer edge of a skylight without changing its clear dimensions or pricing", () => {
  const { model, roof } = fixture();
  const original = structuredClone(model);
  const [{ frame }] = roofOpenings(model, roof);
  assert.ok(frame);
  const [[left, near], , [right, far]] = frame;
  assert.ok(left < 880 && near < 1500 && right > 1490 && far > 2700);
  for (const spacing of [406.4, 609.6]) {
    const chords = surfaceTrusses(model, roof, spacing).filter(
      (m) => m.role === "bottom chord",
    );
    const crossing = chords.filter(
      ({ start: [x] }) =>
        x + TRUSS_WIDTH / 2 > left && x - TRUSS_WIDTH / 2 < right,
    );
    assert.ok(crossing.some((m) => m.end[2] === near));
    assert.ok(crossing.some((m) => m.start[2] === far));
    assert.ok(crossing.every((m) => m.end[2] <= near || m.start[2] >= far));
  }
  assert.equal(
    buildEstimate(model).total,
    buildEstimate({ ...model, scheduleEntries: [] }).total,
  );
  assert.deepEqual(model, original);
});

test("only interactive views have skylight pick targets and the perimeter stays open in exports", () => {
  const { model, roof } = fixture();
  const [opening] = roofOpenings(model, roof);
  for (const framing of [true, false])
    for (const openingGuides of [true, false]) {
      const root = new THREE.Group(),
        objects = new Map<string, THREE.Group>();
      drawModel(root, objects, {
        model,
        spacing: 406.4,
        levelId: "",
        roofVisible: true,
        selected: opening.id,
        framing,
        openingGuides,
      });
      root.updateMatrixWorld(true);
      const pick = (x: number) =>
        new THREE.Raycaster(
          new THREE.Vector3(x, 10, 2),
          new THREE.Vector3(0, -1, 0),
        ).intersectObject(objects.get(roof.id)!, true)[0]?.object;
      assert.equal(
        pick(1.1)?.userData.elementId,
        openingGuides ? opening.id : undefined,
      );
      if (framing) assert.equal(pick(0.86)?.userData.elementId, opening.id);
      assert.equal(objects.has(opening.id), false);
      disposeModel(root);
    }
});

test("pitched chord faces stop flush against the vertical skylight perimeter", () => {
  const { model, roof } = fixture();
  for (const v of [...roof.vertices, ...roof.voids![0]]) v[1] += v[2] / 3;
  const root = new THREE.Group(),
    objects = new Map<string, THREE.Group>();
  drawModel(root, objects, {
    model,
    spacing: 406.4,
    levelId: "",
    roofVisible: true,
    selected: null,
    framing: true,
  });
  root.updateMatrixWorld(true);
  const group = objects.get(roof.id)!;
  const trusses = group.children.find(
    (mesh) => mesh instanceof THREE.InstancedMesh,
  )!;
  const [opening] = roofOpenings(model, roof);
  const [[left, near], , [right, far]] = opening.frame!;
  const matrix = new THREE.Matrix4();
  trusses.geometry.computeBoundingBox();
  for (let i = 0; i < trusses.count; i++) {
    trusses.getMatrixAt(i, matrix);
    const box = trusses.geometry
      .boundingBox!.clone()
      .applyMatrix4(matrix.premultiply(trusses.matrixWorld));
    if (box.max.x * 1000 > left && box.min.x * 1000 < right)
      assert.ok(
        box.max.z * 1000 <= near + 0.01 || box.min.z * 1000 >= far - 0.01,
      );
  }
  disposeModel(root);
});
