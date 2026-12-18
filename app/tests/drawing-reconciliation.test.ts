import { test } from "node:test";
import assert from "node:assert/strict";
import { blankModel, type WallData } from "../src/lib/model";
import { compileRooms, type Inventory } from "../src/lib/room-extraction";
import type { PageEvidence } from "../src/lib/worker";
import type { ShellDraftData } from "../src/lib/shell";
import { previewRoomTrusses } from "../src/lib/truss-review";

const source = {
  page: 1,
  note: "Test clear dimension",
  region: [0.1, 0.1, 0.8, 0.8],
};
const ref = { ...source, planId: "p", sheet: "A" };
const dim = (valueMm: number) => ({
  valueMm,
  evidence: [source],
  estimated: false,
});
const cal = {
  levels: [
    {
      id: "g",
      planPage: 1,
      anchor: [0, 0],
      rotationDegrees: 0,
      scale: { lengthMm: 10160, start: [0, 0], end: [1, 0] },
    },
  ],
  sheets: [{ page: 1, sheet: "A" }],
} as ShellDraftData;
function make() {
  const m = blankModel();
  const base = { inferred: true, evidence: [ref], height: 2700 };
  m.levels = [
    {
      ...base,
      id: "g",
      label: "Main",
      elevation: 0,
      outline: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
        [0, 10000],
      ],
      voids: [],
    },
  ];
  const wall = (id: string, start: number[], end: number[]): WallData => ({
    ...base,
    id,
    start,
    end,
    label: id,
    role: "interior",
    thickness: 150,
    levelId: "g",
  });
  m.walls = [
    { ...wall("n", [2000, 2465], [4000, 2465]), role: "exterior" },
    wall("s", [2000, 5730], [7000, 5730]),
    wall("e", [6679, 2000], [6679, 6500]),
    wall("w", [2465, 2000], [2465, 6300]),
  ];
  const inventory: Inventory = {
    version: 2,
    issues: [],
    rooms: [
      {
        roomId: "rm",
        levelId: "g",
        label: "Study",
        ceilingType: "flat",
        ceilingHeight: dim(2700),
        evidence: [source],
        note: "",
        kind: "ceiling",
        upperLevelId: null,
        parts: [
          {
            label: "Study",
            corners: [
              [0.25, 0.25],
              [0.65, 0.25],
              [0.65, 0.55],
              [0.25, 0.55],
            ],
            clearWidth: dim(4064),
            clearDepth: dim(2946.4),
          },
        ],
      },
    ],
  };
  const page: PageEvidence = {
    page: 1,
    width: 400,
    height: 400,
    rotation: 0,
    text: "",
    lines: [],
    images: [],
    drawingGeometry: {
      version: 1,
      marks: [
        { axis: 0, inches: 160, region: [0.43, 0.45, 0.47, 0.46] },
        { axis: 1, inches: 120, region: [0.35, 0.39, 0.36, 0.41] },
      ],
      runs: [
        [0, 187, 100, 260, 0.24],
        [1, 147, 100, 220, 0.24],
        [0, 100, 100, 260, 1],
        [0, 94, 158, 260, 1],
        [0, 220, 100, 260, 1],
        [1, 100, 100, 220, 1],
        [1, 260, 100, 220, 1],
      ],
    },
  };
  const run = (write = true) =>
    compileRooms(inventory, m, cal, [page], "p", write);
  return { m, inventory, page, run };
}
test("a dimension line corrects rotated text, completes a return and fits the opposite partition in a new draft", () => {
  const { m, inventory, run } = make();
  const before = structuredClone({ m, inventory });
  const result = run();
  assert.deepEqual({ m, inventory }, before);
  assert.equal(result.walls.length, 5);
  assert.equal(result.walls[1].start[1], 5663);
  assert.equal(result.roomMeasurements![0].parts[0].depthMm, 3048);
  assert.match(result.roomMeasurements![0].note, /Original reading/);
  assert.equal(result.trussZones![0].confirmed, false);
  const preview = previewRoomTrusses(result, {
    levelId: "g",
    zoneIds: result.trussZones!.map((z) => z.id),
    suggestedHeightMm: null,
    overrides: {},
  });
  assert.equal(preview.ready, 1);
  assert.deepEqual(run(), result);
});
test("room-only reruns and manual layouts preserve the shell", () => {
  const { m, run } = make();
  assert.deepEqual(run(false).walls, m.walls);
  m.framingAssemblies = [];
  m.roomMeasurements = run(false).roomMeasurements;
  assert.deepEqual(run().walls, m.walls);
});
test("no inferred return from an interrupted stroke, missing calibration evidence, or ambiguous measurement", () => {
  for (const kind of ["door", "label only", "conflict", "scan", "estimate"]) {
    const { m, page, run, inventory } = make();
    const g = page.drawingGeometry!;
    if (kind === "door") g.runs[3][3] = 207;
    if (kind === "label only") g.runs.splice(1, 1);
    if (kind === "conflict") g.marks.push({ ...g.marks[1], inches: 121 });
    if (kind === "scan") page.drawingGeometry = null;
    if (kind === "estimate") inventory.rooms[0].ceilingHeight.estimated = true;
    const result = run();
    assert.equal(result.walls.length, m.walls.length, kind);
    if (kind === "conflict" || kind === "scan" || kind === "label only")
      assert.equal(result.roomMeasurements![0].parts[0].depthMm, 2946.4);
  }
});

test("arrow tips corroborate cited dimensions on vector-only pages, never estimates or a single axis", () => {
  for (const kind of ["both", "one", "estimate", "conflicting"]) {
    const { page, inventory, m, run } = make();
    const geometry = page.drawingGeometry!;
    geometry.marks = [];
    geometry.arrows = [
      [0, 190, 100, 260],
      [1, 170, 100, 220],
    ];
    if (kind === "one") geometry.arrows.shift();
    if (kind === "conflicting") geometry.arrows.push([1, 169, 100, 221]);
    inventory.rooms[0].parts[0].clearDepth = {
      ...dim(3048),
      estimated: kind === "estimate",
    };
    m.walls[0].end[0] = 7000;
    m.walls[1].start[1] = m.walls[1].end[1] = 5783;
    const n = run();
    assert.equal(n.walls[1].start[1], kind === "both" ? 5663 : 5783, kind);
    assert.equal(n.walls.length, m.walls.length);
  }
});
test("an unverified compartment soffit never inherits a parent height or the floor suggestion", () => {
  const { inventory, run } = make();
  const r = inventory.rooms[0];
  r.ceilingHeight = { ...dim(2700), estimated: true };
  r.parts[0].label = "East WC";
  r.note = "Local soffits not verified.";
  const m = run();
  assert.equal(m.roomMeasurements![0].ceilingHeightMm, 2700);
  assert.equal(m.trussZones![0].heightUnresolved, true);
  const p = previewRoomTrusses(m, {
    levelId: "g",
    zoneIds: [m.trussZones![0].id],
    suggestedHeightMm: 2700,
    overrides: {},
  });
  assert.equal(p.rooms[0].status, "height-needed");
});
test("align a stepped room to its real wall corner without filling or counting the open seam", () => {
  const { m, inventory, page, run } = make();
  page.drawingGeometry = null;
  const wall = m.walls[1];
  wall.start = [2400, 5500];
  wall.end = [3600, 5500];
  m.walls[2].start = [3600, 5500];
  m.walls[2].end = [3600, 7000];
  const empty = { valueMm: null, estimated: false, evidence: [] };
  const main = inventory.rooms[0].parts[0];
  main.clearWidth = main.clearDepth = empty;
  main.corners = [
    [0.25, 0.25],
    [0.65, 0.25],
    [0.65, 0.56],
    [0.25, 0.56],
  ];
  inventory.rooms[0].parts.push({
    ...main,
    label: "Return",
    corners: [
      [0.35, 0.56],
      [0.65, 0.56],
      [0.65, 0.66],
      [0.35, 0.66],
    ],
  });
  const result = run();
  const [a, b, rest] = result.trussZones!;
  assert.equal(rest.coverageBand, "remainder");
  assert.equal(a.width + rest.width, 4064);
  assert.equal(rest.center[1] + rest.depth / 2, 5425);
  assert.equal(a.center[1] + a.depth / 2, 5425);
  assert.equal(b.center[1] - b.depth / 2, 5425);
  assert.equal(b.center[0] - b.width / 2, 3675);
  assert.deepEqual(result.walls, m.walls);
  assert(!a.confirmed && !b.confirmed);
});

test("a conflicting verified size across a shared partition blocks the shift", () => {
  const { page, inventory, m, run } = make();
  m.walls[0].end[0] = 7000;
  m.walls.push({
    ...m.walls[1],
    id: "far",
    start: [2000, 8420],
    end: [7000, 8420],
  });
  const other = structuredClone(inventory.rooms[0]);
  other.roomId = "neighbor";
  other.parts[0].corners = [
    [0.25, 0.57],
    [0.65, 0.57],
    [0.65, 0.82],
    [0.25, 0.82],
  ];
  other.parts[0].clearDepth = dim(2540);
  inventory.rooms.push(other);
  page.drawingGeometry!.marks.push({
    axis: 1,
    inches: 100,
    region: [0.36, 0.69, 0.37, 0.7],
  });
  page.drawingGeometry!.runs.push([1, 147, 228.5, 328.5, 0.24]);
  assert.equal(run().walls[1].start[1], 5730);
});
test("a return cannot pass through an opening and a near jamb remains flagged", () => {
  const { m, run } = make();
  m.openings = [
    {
      id: "door",
      label: "Entry",
      levelId: "g",
      wallId: "e",
      kind: "door",
      tag: "D",
      operation: "swing",
      height: 2200,
      sill: 0,
      width: 700,
      offset: 150,
      inferred: true,
      evidence: [ref],
    },
  ];
  assert.equal(run().walls.length, 4);
  m.openings[0].offset = 530;
  const near = run();
  assert.equal(near.walls.length, 5);
  assert(near.issues.some((i) => i.id.startsWith("jamb-") && !i.resolved));
  assert.deepEqual(near.openings, m.openings);
});

test("two facing clear dimensions and paired strokes determine a common partition envelope", () => {
  for (const mode of ["both", "missing line", "locked", "ambiguous"]) {
    const { page, inventory, m, run } = make();
    const g = page.drawingGeometry!;
    m.walls[0].end[0] = 7000;
    const w = m.walls[1];
    w.start[1] = w.end[1] = 5664.2;
    w.thickness = 80;
    m.walls.push({ ...w, id: "f", start: [2000, 8320.4], end: [7000, 8320.4] });
    const other = structuredClone(inventory.rooms[0]);
    other.roomId = "neighbor";
    other.parts[0].corners = [
      [0.25, 0.565],
      [0.65, 0.565],
      [0.65, 0.815],
      [0.25, 0.815],
    ];
    other.parts[0].clearDepth = dim(2540);
    inventory.rooms.push(other);
    g.marks.push({ axis: 1, inches: 100, region: [0.36, 0.68, 0.37, 0.7] });
    g.runs.push([1, 147, 226, 326, 0.24]);
    if (mode !== "missing line") g.runs.push([0, 226, 100, 260, 1]);
    if (mode === "ambiguous") g.runs.push([0, 226.1, 100, 260, 1]);
    const result = run(mode !== "locked");
    const fitted = result.walls[1];
    assert.deepEqual(fitted.start, w.start);
    assert.deepEqual(fitted.end, w.end);
    assert(
      Math.abs(fitted.thickness - (mode === "both" ? 152.4 : 80)) < 0.01,
      mode,
    );
    assert.equal(w.thickness, 80);
  }
});
test("seat a dimensioned jamb on a return, extending only a free host end and keeping the other opening fixed", () => {
  for (const mode of [
    "free",
    "attached",
    "wrong size",
    "manual",
    "duplicate",
  ]) {
    const { page, m, run } = make();
    const g = page.drawingGeometry!;
    g.marks.push({ axis: 1, inches: 28, region: [0.66, 0.192, 0.67, 0.208] });
    g.runs.push([1, 273, 66, 94, 0.24]);
    if (mode === "duplicate") g.marks.push({ ...g.marks.at(-1)! });
    m.walls[2].start[1] = 1700;
    if (mode === "attached")
      m.walls.push({
        ...m.walls[1],
        id: "cap",
        start: [6679, 1700],
        end: [8600, 1700],
      });
    const door = {
      id: "door",
      label: "Entry",
      levelId: "g",
      wallId: "e",
      kind: "door" as const,
      tag: "D",
      operation: "slide",
      height: 2200,
      sill: 0,
      width: mode === "wrong size" ? 700 : 711.2,
      offset: 0,
      inferred: mode !== "manual",
      evidence: [ref],
    };
    m.openings = [door, { ...door, id: "other", offset: 2000, tag: "E" }];
    const result = run(),
      host = result.walls[2],
      moved = result.openings[0];
    assert.equal(moved.width, door.width);
    assert.equal(host.start[1] + result.openings[1].offset, 3700);
    if (mode === "free") {
      assert.equal(host.start[1] + moved.offset + moved.width, 2388);
      assert.ok(!result.issues.some((i) => i.id.startsWith("jamb-")));
    } else {
      assert.deepEqual(moved, door, mode);
      assert.ok(
        result.issues.some((i) => i.id.startsWith("jamb-")),
        mode,
      );
    }
  }
});

test("a missing dimension label can block a conflicting span without inventing a printed measurement", () => {
  const { m, inventory, page, run } = make();
  m.walls[0].end[0] = 7000;
  const g = page.drawingGeometry!;
  g.marks = [];
  g.arrows = [[1, 147, 100, 220]];
  inventory.rooms[0].parts[0].clearDepth = {
    valueMm: null,
    estimated: false,
    evidence: [],
  };
  const n = run(),
    z = n.trussZones![0];
  assert.equal(z.scaledClearMm?.depth, 3048);
  assert.equal(z.printedClearMm?.depth, undefined);
  assert.equal(n.roomMeasurements![0].parts[0].depthMm, null);
  assert.deepEqual(n.walls, m.walls);
  const result = previewRoomTrusses(n, {
    levelId: "g",
    zoneIds: [z.id],
    suggestedHeightMm: null,
    overrides: {},
  });
  assert.equal(result.trussCount, 0);
  assert.match(result.rooms[0].message, /arrows/);
});
test("a closed outline preserves conflicting printed dimensions and does not confirm its height", () => {
  const { m, inventory, page, run } = make();
  page.drawingGeometry = null;
  m.walls[0].end[0] = 7000;
  m.walls[1].end[0] = 6679;
  m.walls[1].start[0] = 2465;
  const r = inventory.rooms[0];
  r.ceilingHeight.valueMm = null;
  const n = run(),
    z = n.trussZones![0];
  assert.equal(z.heightUnresolved, true);
  assert.equal(z.printedClearMm?.depth, 2946.4);
  assert.equal(z.depth, 3115);
  assert.ok(n.issues.some((i) => i.id === "faces-" + z.id && !i.resolved));
  assert.equal(
    previewRoomTrusses(n, {
      levelId: "g",
      zoneIds: [z.id],
      suggestedHeightMm: 2700,
      overrides: {},
    }).trussCount,
    0,
  );
});
test("an estimated bathroom height never supplies a nested WC without independent evidence", () => {
  const { inventory, run } = make();
  const r = inventory.rooms[0];
  r.label = "Bath";
  r.ceilingHeight.estimated = true;
  r.parts[0].label = "West WC";
  r.parts.push({ ...r.parts[0], label: "Main bath", corners: [] });
  const n = run();
  assert.equal(n.roomMeasurements![0].ceilingHeightMm, 2700);
  assert(n.trussZones![0].heightUnresolved);
});

test("a recessed corner needs a continuous paired continuation, an empty sweep and a free partition", () => {
  for (const mode of ["fit", "interrupted", "crossing", "hosted", "manual"]) {
    const { m, inventory, page, run } = make();
    const wall = (
      id: string,
      start: number[],
      end: number[],
      external = false,
    ): WallData => ({
      ...m.walls[1],
      id,
      start,
      end,
      role: external ? "exterior" : "interior",
    });
    m.walls = [
      wall("top", [2465, 2465], [6679, 2465], true),
      wall("step", [6679, 2465], [6679, 2840], true),
      wall("beyond", [6679, 2840], [9000, 2840], true),
      wall("west", [2465, 2465], [2465, 6300]),
      wall("divider", [6320, 2465], [6320, 6000]),
      wall("bottom", [6320, 6000], [4300, 6000]),
    ];
    if (mode === "crossing")
      m.walls.push(wall("brace", [6200, 3500], [7000, 3500]));
    if (mode === "manual") m.walls[4].inferred = false;
    m.openings = [
      {
        id: "door",
        label: "Entry",
        levelId: "g",
        wallId: mode === "hosted" ? "divider" : "bottom",
        kind: "door",
        tag: "D",
        operation: "slide",
        height: 2200,
        sill: 0,
        width: 700,
        offset: 150,
        inferred: true,
        evidence: [ref],
      },
    ];
    const g = page.drawingGeometry!;
    g.marks.length = 1;
    g.runs = [
      [0, 187, 100, 260, 0.24],
      [1, 260, 110, 240, 1],
      [1, 265.9, 110, mode === "interrupted" ? 198 : 240, 1],
    ];
    inventory.rooms[0].parts[0].clearDepth.valueMm = null;
    const n = run();
    if (mode === "fit") {
      assert.deepEqual(n.walls[4].start, [6679, 2840]);
      assert.deepEqual(n.walls[4].end, n.walls[5].start);
      assert.equal(n.walls[5].start[0] - n.openings[0].offset, 6170);
      assert.deepEqual(n.walls.slice(0, 3), m.walls.slice(0, 3));
    } else assert.deepEqual(n.walls, m.walls, mode);
  }
});
test("a measured recess moves both sides of an open seam together without creating a support", () => {
  const { m, page, inventory, run } = make(),
    g = page.drawingGeometry!;
  const r = inventory.rooms[0],
    first = r.parts[0];
  first.corners = [
    [0.25, 0.25],
    [0.45, 0.25],
    [0.45, 0.56],
    [0.25, 0.56],
  ];
  first.clearWidth = dim(2032);
  first.clearDepth.valueMm = null;
  r.parts.push({
    ...first,
    label: "Access leg",
    corners: [
      [0.35, 0.56],
      [0.45, 0.56],
      [0.45, 0.7],
      [0.35, 0.7],
    ],
    clearWidth: { ...dim(1016) },
  });
  g.marks = [];
  g.arrows = [[1, 120, 100, 220]];
  g.runs = [
    [0, 100, 100, 180, 1],
    [0, 220, 100, 140, 1],
  ];
  m.walls = [];
  const n = run(),
    [a, b] = n.trussZones!;
  assert.equal(a.center[1] + a.depth / 2, 5588);
  assert.equal(b.center[1] - b.depth / 2, 5588);
  assert.equal(n.walls.length, 0);
  assert.equal(
    previewRoomTrusses(n, {
      levelId: "g",
      zoneIds: [a.id, b.id],
      suggestedHeightMm: null,
      overrides: {},
    }).trussCount,
    0,
  );
});

test("a fractional dimension is taken between ticks, never from an overshooting leader alone", () => {
  const { page, run } = make();
  const g = page.drawingGeometry!;
  g.marks[1].inches = 120.5;
  g.runs[1] = [1, 147, 93, 227.5, 0.24];
  assert.equal(run(false).roomMeasurements![0].parts[0].depthMm, 2946.4);
  g.ticks = [[1, 147, 100, 220.5]];
  assert.equal(run(false).roomMeasurements![0].parts[0].depthMm, 120.5 * 25.4);
  g.ticks.push([1, 148, 99, 219.5]);
  assert.equal(run(false).roomMeasurements![0].parts[0].depthMm, 2946.4);
});

test("a native long dimension can recover a dropped inch suffix only with a close two-ended trace", () => {
  for (const close of [true, false]) {
    const { page, inventory, run } = make();
    const p = inventory.rooms[0].parts[0];
    p.clearWidth = dim(152 * 25.4);
    if (!close) p.corners[1][0] = p.corners[2][0] = 0.635;
    page.drawingGeometry!.runs.push([0, 188, 100, 260, 0.24]);
    assert.equal(
      run(false).roomMeasurements![0].parts[0].widthMm,
      (close ? 160 : 152) * 25.4,
    );
  }
});

test("both bays use a shared clear dimension even without ceiling heights", () => {
  const { page, inventory, m, run } = make();
  m.walls[0].end[0] = 7000;
  const wall = m.walls[1];
  wall.thickness = 152.4;
  wall.start[1] = wall.end[1] = 5730;
  m.walls.push({
    ...wall,
    id: "south",
    start: [2000, 8356.6],
    end: [7000, 8356.6],
  });
  const r = inventory.rooms[0];
  r.ceilingHeight = { valueMm: null, estimated: false, evidence: [] };
  const neighbor = structuredClone(r);
  neighbor.roomId = "other";
  neighbor.parts[0].corners = [
    [0.25, 0.565],
    [0.65, 0.565],
    [0.65, 0.815],
    [0.25, 0.815],
  ];
  neighbor.parts[0].clearDepth = dim(2540);
  inventory.rooms.push(neighbor);
  const g = page.drawingGeometry!;
  g.marks.push({ axis: 1, inches: 100, region: [0.36, 0.68, 0.37, 0.7] });
  g.runs.push(
    [1, 147, 226, 326, 0.24],
    [0, 226, 100, 260, 1],
    [0, 326, 100, 260, 1],
  );
  const result = run();
  assert(Math.abs(result.walls[1].start[1] - 5664.2) < 0.01);
  assert(
    result.walls[1].evidence.some((e) =>
      e.note.includes("adjacent clear sizes"),
    ),
  );
  assert.equal(result.trussZones!.length, 2);
  assert(result.trussZones!.every((z) => z.heightUnresolved && !z.confirmed));
  assert.deepEqual(run(false).walls, m.walls);
  wall.inferred = false;
  assert.deepEqual(run().walls[1], wall);
});

test("the measured cross-passage owns the intersection once and no seam becomes a wall", async () => {
  const { stabilizeDraft } = await import("../src/lib/drawing-reconciliation");
  const { m, run } = make();
  const template = run(false).trussZones![0];
  const base = m.walls[1];
  m.walls = [
    { ...base, id: "west", start: [1925, 1000], end: [1925, 9000] },
    { ...base, id: "eastA", start: [3075, 1000], end: [3075, 4000] },
    { ...base, id: "eastB", start: [3075, 5000], end: [3075, 9000] },
  ];
  m.trussZones = [
    {
      ...template,
      id: "long",
      center: [2500, 5000],
      width: 1000,
      depth: 8000,
      printedClearMm: { width: 1000 },
    },
    {
      ...template,
      id: "cross",
      center: [5500, 4500],
      width: 5000,
      depth: 1000,
      printedClearMm: { depth: 1000 },
    },
  ];
  const apply = () => stabilizeDraft(structuredClone(m), new Map(), new Map());
  const split = apply();
  assert.deepEqual(split.walls, m.walls);
  assert.equal(split.trussZones!.length, 3);
  assert.equal(
    split.trussZones!.reduce((a, z) => a + z.width * z.depth, 0),
    13000000,
  );
  assert(split.trussZones!.every((z) => !z.confirmed));
  assert.equal(split.trussZones![1].width, 6000);
  m.walls.push({
    ...base,
    id: "divider",
    start: [3060, 4000],
    end: [3060, 5000],
  });
  assert.equal(apply().trussZones!.length, 2);
  m.walls.pop();
  m.trussZones[1].confirmed = true;
  assert.equal(apply().trussZones!.length, 2);
  m.trussZones[1].confirmed = false;
  m.walls.pop();
  assert.equal(apply().trussZones!.length, 2);
});

test("a chain tick inside a wall gives a separate scaled clearance without changing the source", () => {
  const { m, inventory, page, run } = make();
  const g = page.drawingGeometry!;
  g.marks = [{ axis: 0, inches: 163, region: [0.43, 0.195, 0.46, 0.205] }];
  g.runs = [
    [1, 94, 100, 220, 1],
    [1, 100, 100, 220, 1],
    [1, 260, 100, 220, 1],
  ];
  g.chainTicks = [[0, 80, 97, 260]];
  inventory.rooms[0].parts[0].clearWidth = dim(163 * 25.4);
  const before = structuredClone(m);
  const z = run().trussZones![0];
  assert.equal(z.printedClearMm?.width, undefined);
  assert.ok(Math.abs(z.scaledClearMm!.width! - 4064) < 0.01);
  assert.ok(z.evidence.some((e) => e.note.includes("within the wall")));
  assert.deepEqual(m, before);
  assert.equal(run(false).trussZones![0].printedClearMm?.width, 163 * 25.4);
  g.runs.shift();
  assert.equal(run().trussZones![0].printedClearMm?.width, 163 * 25.4);
});

test("an unmeasured tail meeting a full-width passage is only counted once", async () => {
  const { stabilizeDraft } = await import("../src/lib/drawing-reconciliation");
  const { m, run } = make();
  const template = run(false).trussZones![0];
  m.walls = [];
  m.trussZones = [
    {
      ...template,
      id: "leg",
      roomId: "a",
      center: [3500, 4000],
      width: 1000,
      depth: 6000,
      printedClearMm: undefined,
    },
    {
      ...template,
      id: "cross",
      roomId: "b",
      center: [3000, 6500],
      width: 4000,
      depth: 1000,
      printedClearMm: { depth: 1000 },
    },
  ];
  const apply = () => stabilizeDraft(structuredClone(m), new Map(), new Map());
  assert.equal(apply().trussZones![0].depth, 5000);
  assert.deepEqual(apply().walls, []);
  m.trussZones[0].confirmed = true;
  assert.equal(apply().trussZones![0].depth, 6000);
  m.trussZones[0].confirmed = false;
  m.trussZones[1].width = 1100;
  assert.equal(apply().trussZones![0].depth, 6000);
});

test("a short pier across a recess preserves its source and blocks automatic fitting", () => {
  const { page, inventory, run } = make();
  const g = page.drawingGeometry!;
  g.marks = [{ axis: 1, inches: 24, region: [0.4, 0.275, 0.41, 0.285] }];
  g.ticks = [[1, 160, 100, 124]];
  g.runs = [
    [0, 100, 100, 260, 1],
    [0, 124, 150, 170, 1],
    [0, 119, 150, 170, 1],
  ];
  const room = inventory.rooms[0],
    part = room.parts[0];
  part.corners[2][1] = part.corners[3][1] = 0.31;
  part.clearDepth = dim(24 * 25.4);
  room.parts.push({
    ...part,
    corners: [
      [0.25, 0.31],
      [0.4, 0.31],
      [0.4, 0.55],
      [0.25, 0.55],
    ],
  });
  const z = run().trussZones![0];
  assert.equal(z.partialEnd, true);
  assert.equal(z.printedClearMm?.depth, undefined);
  assert.ok(Math.abs(z.scaledClearMm!.depth! - 19 * 25.4) < 0.01);
  g.runs.pop();
  assert.equal(run().trussZones![0].partialEnd, undefined);
});

test("paired drawing corners resolve overlapping room steps only with two distinct wall faces", async () => {
  const { stabilizeDraft } = await import("../src/lib/drawing-reconciliation");
  const { m, run } = make();
  const z = run(false).trussZones![0];
  m.walls = [];
  const patch = (
    id: string,
    roomId: string,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
  ) => ({
    ...z,
    roomId,
    id,
    center: [(x0 + x1) / 2, (y0 + y1) / 2] as [number, number],
    width: x1 - x0,
    depth: y1 - y0,
    printedClearMm: undefined,
  });
  m.trussZones = [
    patch("a", "A", 4000, 6000, 1000, 4400),
    patch("u", "A", 1500, 4000, 1000, 3900),
    patch("b", "B", 1500, 4140, 4100, 7500),
    patch("v", "B", 4140, 6000, 4600, 7500),
  ];
  const lines = [
    { axis: 1 as const, at: 3950, lo: 3900, hi: 4400 },
    { axis: 0 as const, at: 4400, lo: 3950, hi: 6000 },
    { axis: 1 as const, at: 3800, lo: 4100, hi: 4600 },
    { axis: 0 as const, at: 4100, lo: 1500, hi: 3800 },
  ];
  const fit = () =>
    stabilizeDraft(
      structuredClone(m),
      new Map(),
      new Map(),
      undefined,
      new Map([["g", lines]]),
    );
  const [a, u, b, v] = fit().trussZones!;
  assert.equal(a.center[0] - a.width / 2, 3950);
  assert.equal(u.center[0] + u.width / 2, 3950);
  assert.equal(b.center[0] + b.width / 2, 3800);
  assert.equal(v.center[0] - v.width / 2, 3800);
  assert.deepEqual(fit().walls, []);
  lines.pop();
  assert.deepEqual(fit().trussZones, m.trussZones);
});

import { sectionClearance, interiorReturn } from "../src/lib/section-clearance";

test("same-cut measurements corroborate a line pair and flag an ambiguous dropped ceiling", () => {
  const page: PageEvidence = {
    page: 2,
    width: 1000,
    height: 1000,
    rotation: 0,
    text: "",
    images: [],
    lines: [],
    drawingGeometry: {
      version: 1,
      marks: [{ axis: 1, inches: 120, region: [0.1, 0.24, 0.11, 0.26] }],
      runs: [
        [1, 110, 200, 300, 0.25],
        [0, 200, 120, 700, 1],
        [0, 300, 120, 700, 1],
        [1, 280, 200, 300, 1],
        [1, 400, 200, 300, 1],
      ],
    },
  };
  const region = [0.27, 0.2, 0.41, 0.3];
  assert.equal(sectionClearance(page, region, 3048)?.ambiguous, false);
  assert.equal(sectionClearance(page, region, 2800), undefined);
  assert.equal(sectionClearance(page, [0.27, 0.6, 0.41, 0.7], 3048), undefined);
  const g = page.drawingGeometry!;
  g.runs.push([0, 210, 280, 400, 0.25]);
  assert.equal(sectionClearance(page, region, 3048)?.ambiguous, true);
  assert.equal(sectionClearance(page, region, 2740)?.mm, 2743);
  g.marks.push({ axis: 1, inches: 132, region: [0.1, 0.24, 0.11, 0.26] });
  assert.equal(sectionClearance(page, region, 3048), undefined);
});
test("a shorter printed return requires a matching perpendicular stroke within the span", () => {
  const measure = { axis: 1 as const, lo: 40, hi: 7340, at: 600, mm: 7315 };
  const ink = [{ axis: 0 as const, at: 7340, lo: 0, hi: 3500 }];
  assert(interiorReturn(0, 8000, 0, 9000, measure, ink));
  assert(!interiorReturn(0, 8000, 0, 9000, measure, []));
  assert(!interiorReturn(0, 8000, 0, 9000, { ...measure, chain: true }, ink));
  assert(!interiorReturn(0, 8000, 900, 9000, measure, ink));
  assert(!interiorReturn(0, 7350, 0, 9000, measure, ink));
});

import { taggedSection } from "../src/lib/section-clearance";
test("a unique boxed section tag locates lower-line evidence without giving an unknown room a height", () => {
  const page: PageEvidence = {
    page: 2,
    width: 1000,
    height: 1000,
    rotation: 0,
    text: "",
    images: [],
    lines: [],
    drawingGeometry: {
      version: 1,
      boxedTags: [{ text: "120", x: 340, y: 246 }],
      marks: [{ axis: 1, inches: 120, region: [0.1, 0.24, 0.11, 0.26] }],
      runs: [
        [1, 110, 200, 300, 0.25],
        [0, 200, 120, 700, 1],
        [0, 300, 120, 700, 1],
        [1, 280, 200, 300, 1],
        [1, 400, 200, 300, 1],
        [0, 210, 280, 400, 0.25],
      ],
    },
  };
  assert.equal(taggedSection(page, "120", null)?.ambiguous, true);
  assert.equal(taggedSection(page, "121", null), undefined);
  page.drawingGeometry!.runs.pop();
  assert.equal(taggedSection(page, "120", null), undefined);
  assert.equal(taggedSection(page, "120", 3048)?.ambiguous, false);
  page.drawingGeometry!.boxedTags!.push({ text: "120", x: 130, y: 700 });
  assert.equal(taggedSection(page, "120", 3048), undefined);
});
