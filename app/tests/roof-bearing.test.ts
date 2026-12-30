import assert from "node:assert/strict";
import { test } from "node:test";
import { addElement } from "../src/lib/editing";
import { buildEstimate } from "../src/lib/estimate";
import { exportParts } from "../src/lib/exports/geometry";
import { MEMBER_FACE } from "../src/lib/framing-constants";
import { blankModel } from "../src/lib/model";
import { surfaceTrusses } from "../src/lib/preview-trusses";
import { TRUSS_DEPTH } from "../src/lib/trusses";

// A shed roof with overhangs, a lower interior partition and a 12-inch
// assembly above the profiled exterior walls, as in the two-story draft.
const plate = (z: number) => 5900 + z / 32;
const depth = 304.8;
function shed() {
  const lower = addElement(blankModel(), "floor", "", 0, 0);
  const upper = addElement(lower.model, "floor", "", 0, 0);
  const { model } = addElement(upper.model, "roof", upper.id, 0, 0);
  const level = model.levels[1];
  const roof = model.roofs[0];
  roof.surface = "roof";
  roof.vertices = roof.vertices.map(([x, , z]) => [x, plate(z) + depth, z]);
  const low = plate(320) - level.elevation;
  const high = plate(5760) - level.elevation;
  for (const x of [320, 5500, 2500]) {
    const interior = x === 2500;
    model.walls.push({
      id: String(x),
      label: "Wall",
      inferred: true,
      evidence: [],
      role: interior ? "interior" : "exterior",
      levelId: upper.id,
      start: [x, 320],
      end: [x, 5760],
      thickness: 150,
      height: interior ? low : high,
      topProfile: interior
        ? undefined
        : [
            [0, low],
            [1, high],
          ],
    });
  }
  return model;
}

test("roof trusses fit between sloping wall tops and the traced roof surface, including overhangs", () => {
  const m = shed();
  const roof = m.roofs[0];
  m.walls[0].topProfile![0][1] += 0.05; // rounded plan coordinates
  const original = structuredClone(m);
  for (const spacing of [406.4, 609.6]) {
    const layout = surfaceTrusses(m, roof, spacing);
    assert.ok(layout.length);
    for (const member of layout) {
      for (const [, y, z] of [member.start, member.end]) {
        const rise = y - plate(z);
        if (member.role === "bottom chord")
          assert.ok(Math.abs(rise - MEMBER_FACE / 2) < 0.1);
        if (member.role === "top chord")
          assert.ok(Math.abs(rise + MEMBER_FACE / 2 - depth) < 0.1);
      }
    }
  }
  assert.deepEqual(m, original);
});

test("shell and framing exports meet the same wall tops and preserve the roof slope", () => {
  const m = shed();
  for (const framing of [false, true]) {
    const roof = exportParts(m, framing).find(
      (p) => p.category === (framing ? "Roof framing" : "Roof"),
    )!;
    const rises = roof.points.map(([, y, z]) => z - plate(-y));
    assert.ok(Math.abs(Math.min(...rises)) < 1);
    assert.ok(Math.abs(Math.max(...rises) - depth) < 1);
    if (!framing) {
      // Closed roofs need outward normals on both the top and underside.
      const normals = roof.faces.map((face) => {
        const [a, b, c] = face.map((i) => roof.points[i]);
        return Math.sign(
          (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
        );
      });
      assert.deepEqual(new Set(normals), new Set([-1, 0, 1]));
    }
  }
});

test("room trusses replace preview spans and installation area at the underside of the roof", () => {
  const m = shed();
  m.walls.pop();
  const original = buildEstimate(m);
  const level = m.levels[1];
  m.trussZones = [
    {
      id: "zone",
      roomId: "room",
      label: "Room",
      levelId: level.id,
      kind: "ceiling",
      confirmed: true,
      inferred: false,
      evidence: [],
      center: [2910, 3000],
      width: 5030,
      depth: 4000,
      rotation: 0,
      spanAxis: "width",
      ceilingHeight: 5800 - level.elevation,
      upperLevelId: null,
    },
  ];
  const estimate = buildEstimate(m);
  const replaced = (5030 * 4000 * Math.hypot(1, 1 / 32)) / 304.8 ** 2;
  assert.ok(Math.abs(original.roofArea - estimate.roofArea - replaced) < 0.01);
  assert.ok(
    estimate.framingQuantities.previewTrusses.roof >
      original.framingQuantities.previewTrusses.roof,
  );
});

test("preserve wall-top and unsupported roof planes when no consistent assembly is modeled", () => {
  const m = shed();
  const roof = m.roofs[0];
  const check = () => {
    const members = surfaceTrusses(m, roof, 406.4);
    const bottom = members.find((v) => v.role === "bottom chord")!;
    assert.equal(bottom.start[1], roof.vertices[0][1] + MEMBER_FACE / 2);
    const top = members.find((v) => v.role === "top chord")!;
    assert.equal(
      top.start[1],
      roof.vertices[0][1] + TRUSS_DEPTH - MEMBER_FACE / 2,
    );
  };
  m.walls[0].topProfile![0][1] += 150;
  check();
  m.walls[0].levelId = m.levels[0].id;
  check();
  m.walls[0].levelId = roof.levelId;
  m.walls[0].topProfile![0][1] -= 150;
  for (const p of roof.vertices) p[1] -= depth;
  check();
});
