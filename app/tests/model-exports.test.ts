import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { blankModel, exampleModel } from "../src/lib/model";
import { MOCK_ESTIMATE_SETTINGS } from "../src/lib/estimate-settings";
import { exportParts } from "../src/lib/exports/geometry";
import { dxf, collada } from "../src/lib/exports/mesh";
import { ifc } from "../src/lib/exports/ifc";
import { planPDF } from "../src/lib/exports/plans";

function twoStoreys() {
  const m = exampleModel();
  m.levels.push({
    ...m.levels[0],
    id: "top",
    label: "Upper floor",
    elevation: 3200,
  });
  m.roofs.push({
    id: "roof",
    label: "Pitch",
    levelId: "top",
    vertices: [
      [0, 6000, 0],
      [12192, 6000, 0],
      [12192, 7000, 9144],
      [0, 7000, 9144],
    ],
    inferred: true,
    evidence: [],
  });
  return m;
}

test("exported framing includes both stories, slab, transformed members and sloped roof, without helper meshes", () => {
  const m = twoStoreys();
  const original = structuredClone(m);
  const parts = exportParts(m, true);
  assert.deepEqual(m, original);
  const floor = parts.find((p) => p.category === "Floor")!;
  assert.equal(floor.levelId, m.levels[0].id);
  assert.deepEqual(new Set(floor.points.map((v) => v[2])), new Set([-150, 0]));
  assert(
    parts.some((p) => p.category === "Floor framing" && p.levelId === "top"),
  );
  assert(
    parts.some(
      (p) => p.category === "Roof framing" && p.points.some((v) => v[2] > 7000),
    ),
  );
  assert(
    parts.some((p) => p.category === "Wall framing" && p.faces.length > 12),
  );
  assert(!parts.some((p) => p.category === "Opening guide"));
  m.estimate = { ...MOCK_ESTIMATE_SETTINGS, concreteSlab: false };
  assert(
    exportParts(m, true).some(
      (p) => p.category === "Floor framing" && p.levelId === m.levels[0].id,
    ),
  );
});

test("shell export keeps model scale, floor elevations, doors and courtyard voids", () => {
  const parts = exportParts(twoStoreys(), false);
  const floor = parts.find(
    (p) => p.category === "Floor" && p.levelId === "top",
  )!;
  assert(
    floor.points.some(([x, y, z]) => x === 12192 && y === -9144 && z === 3200),
  );
  const topArea = floor.faces.reduce((sum, [a, b, c]) => {
    const [p, q, r] = [a, b, c].map((i) => floor.points[i]);
    if ([p, q, r].some((v) => v[2] !== 3200)) return sum;
    return (
      sum +
      Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) /
        2
    );
  }, 0);
  assert.equal(topArea, 12192 * 9144 - 3048 ** 2);
  const roof = parts.find((p) => p.category === "Roof")!;
  for (const face of roof.faces) {
    const [p, q, r] = face.map((index) => roof.points[index]);
    assert((q[0] - p[0]) * (r[1] - p[1]) > (q[1] - p[1]) * (r[0] - p[0]));
  }
  assert(parts.some((p) => p.category === "door"));
  assert(!parts.some((p) => p.category.includes("framing")));
});

test("CAD and SketchUp meshes carry millimetres, categories and matching triangle counts", () => {
  const m = exampleModel();
  m.walls[0].label = 'A & B <"test">';
  const parts = exportParts(m, false);
  const cad = dxf(parts),
    dae = collada(parts);
  assert.match(cad, /\$INSUNITS\r\n70\r\n4\r\n/);
  assert.match(cad, /FRAAIME_WALL/);
  assert(cad.endsWith("0\r\nEOF\r\n"));
  assert.match(dae, /meter="0.001"/);
  assert.match(dae, /Z_UP/);
  assert.match(dae, /A &amp; B &lt;&quot;test&quot;&gt;/);
  assert.equal(
    cad.match(/\b3DFACE\b/g)?.length,
    Array.from(dae.matchAll(/<triangles count="(\d+)"/g)).reduce(
      (sum, m) => sum + Number(m[1]),
      0,
    ),
  );
});

test("IFC4 groups elements by story, escapes STEP strings and gives each root a unique ID", () => {
  const m = twoStoreys();
  m.name = "O'Brien 北";
  const parts = exportParts(m, false);
  const data = ifc(m, parts);
  assert(data.includes("O''Brien \\X2\\5317\\X0\\"));
  assert.equal(data.match(/IFCBUILDINGSTOREY\(/g)?.length, 2);
  assert.equal(data.match(/IFCTRIANGULATEDFACESET\(/g)?.length, parts.length);
  assert(data.includes("IFCCARTESIANPOINT((0.,0.,3200.))"));
  const ids = Array.from(
    data.matchAll(/\('([0-3][a-zA-Z0-9_$]{21})',\$/g),
    (m) => m[1],
  );
  assert(ids.length >= parts.length + 4);
  assert.equal(new Set(ids).size, ids.length);
});
test("plan downloads have a tabloid page per level and reject empty models", async () => {
  const m = twoStoreys();
  const pdf = await PDFDocument.load(await planPDF(m));
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 1224, height: 792 });
  assert.equal(pdf.getTitle(), m.name + " - Floor plans");
  await assert.rejects(planPDF(blankModel()), /Add a floor/);
  assert.throws(() => exportParts(blankModel(), true), /No 3D geometry/);
});
