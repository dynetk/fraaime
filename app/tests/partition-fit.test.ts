import test from "node:test";
import assert from "node:assert/strict";
import { adjustPartition, opposingPartitions } from "../src/lib/partition-fit";
import { alignArrayExtent } from "../src/lib/room-dimensions";
import { blankModel, ModelSchema, type WallData } from "../src/lib/model";
import {
  modelTrusses,
  type Zone,
  fitZoneToWallFaces,
} from "../src/lib/trusses";
const ref = {
  planId: "p",
  sheet: "A1",
  page: 1,
  region: null,
  note: "Check inside dimension.",
};
const base = { label: "Room", inferred: true, evidence: [ref] };
function wall(id: string, start: number[], end: number[]): WallData {
  return {
    ...base,
    levelId: "L",
    id,
    role: "interior",
    height: 2800,
    thickness: 100,
    start,
    end,
  };
}
function fixture() {
  const m = blankModel();
  m.levels = [
    {
      ...base,
      id: "L",
      height: 2800,
      elevation: 0,
      outline: [
        [-5000, -5000],
        [5000, -5000],
        [5000, 5000],
        [-5000, 5000],
      ],
      voids: [],
    },
  ];
  m.walls = [
    wall("west", [-1800, -1800], [-1800, 1800]),
    wall("east", [1800, 1800], [1800, -1800]),
    wall("return", [-1800, 300], [-500, 300]),
  ];
  m.openings = [
    {
      ...base,
      id: "op",
      wallId: "return",
      levelId: "L",
      kind: "door",
      tag: "101",
      sill: 0,
      width: 700,
      offset: 200,
      height: 2200,
      operation: "swing",
    },
  ];
  return m;
}
function room(): Zone {
  return {
    ...base,
    id: "room",
    roomId: "room",
    levelId: "L",
    rotation: 0,
    center: [0, 0],
    width: 3500,
    depth: 3680,
    printedClearMm: { width: 3500, depth: 3600 },
    confirmed: false,
    kind: "ceiling",
    upperLevelId: null,
    ceilingHeight: 2800,
  };
}
test("inside-face adjustment joins the return and keeps its hosted opening in world coordinates", () => {
  const m = fixture(),
    before = structuredClone(m);
  const [pair] = opposingPartitions(m, m.walls[0]);
  assert.equal(pair.clear, 3500);
  assert.equal(pair.sign, -1);
  const updated = adjustPartition(m, "west", pair.axis, 70, ref);
  assert.deepEqual(m, before);
  assert.equal(opposingPartitions(updated, updated.walls[0])[0].clear, 3430);
  assert.equal(updated.walls[2].start[0], -1730);
  assert.equal(updated.walls[2].start[0] + updated.openings[0].offset, -1600);
  assert.deepEqual(updated.walls[1], before.walls[1]);
  assert.equal(
    ModelSchema.parse(JSON.parse(JSON.stringify(updated))).walls[0].evidence
      .length,
    2,
  );
});
test("a large shift, opening collision, manual return, and existing truss layouts block a change", () => {
  const m = fixture();
  assert.throws(() => adjustPartition(m, "west", 0, 101, ref));
  assert.throws(() => adjustPartition(m, "west", 1, 30, ref));
  m.openings[0].offset = 30;
  assert.throws(() => adjustPartition(m, "west", 0, 50, ref), /opening/);
  m.walls[2].inferred = false;
  assert.throws(() => adjustPartition(m, "west", 0, 10, ref), /connecting/);
  m.trussZones = [{ ...room(), members: [] }];
  assert.throws(() => adjustPartition(m, "west", 0, 10, ref), /member/);
});
test("a single clear array edge anchors the printed cross size while the span still needs opposing walls", () => {
  const m = fixture(),
    z = room();
  m.walls = [wall("north", [-2000, -1850], [2000, -1850])];
  const adjusted = alignArrayExtent(m, z);
  assert.equal(adjusted.depth, 3600);
  assert.equal(adjusted.width, z.width);
  assert.throws(() => fitZoneToWallFaces(m, adjusted), /opposing wall/);
  m.walls.push(
    wall("west", [-1800, -1850], [-1800, 1850]),
    wall("east", [1800, -1850], [1800, 1850]),
  );
  m.trussZones = [{ ...fitZoneToWallFaces(m, adjusted), confirmed: true }];
  assert.equal(modelTrusses(m).zones.length, 1);
});
test("array alignment refuses ambiguous walls, unsupported changes, voids and manual geometry", () => {
  const z = room(),
    m = fixture();
  m.walls = [wall("north", [-2000, -1850], [2000, -1850])];
  for (const variant of [
    { ...z, confirmed: true },
    { ...z, members: [] },
    { ...z, inferred: false },
    { ...z, printedClearMm: { depth: 3200 } },
  ])
    assert.equal(alignArrayExtent(m, variant), variant);
  m.walls.push(wall("south", [-2000, 1850], [2000, 1850]));
  assert.equal(alignArrayExtent(m, z), z);
  m.walls.pop();
  m.levels[0].voids = [
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
  ];
  assert.equal(alignArrayExtent(m, z), z);
});
import { previewRoomTrusses } from "../src/lib/truss-review";
test("a drifted trace fits the four inside faces without changing the source, including when support is missing", () => {
  const m = fixture();
  m.openings = [];
  m.walls = [
    wall("west", [-1800, -1450], [-1800, 1450]),
    wall("east", [1800, -1450], [1800, 1450]),
    wall("north", [-1800, -1450], [1800, -1450]),
    wall("south", [-1800, 1450], [1800, 1450]),
  ];
  const z = {
    ...room(),
    width: 3600,
    depth: 2770,
    center: [-80, 0] as [number, number],
    printedClearMm: undefined,
  };
  m.trussZones = [z];
  const preview = () =>
    previewRoomTrusses(m, {
      levelId: "L",
      zoneIds: [z.id],
      suggestedHeightMm: null,
      overrides: {},
    });
  const before = structuredClone(m),
    p = preview();
  assert.deepEqual(m, before);
  assert.equal(p.ready, 1);
  assert.equal(p.model.trussZones![0].width, 3500);
  assert.equal(p.model.trussZones![0].depth, 2800);
  m.trussZones = [{ ...z, printedClearMm: { width: 3400 } }];
  assert.equal(preview().ready, 0);
  m.trussZones = [z];
  m.walls.pop();
  assert.equal(preview().ready, 0);
});
test("a verified recess can trim the free edge only when the fixed face matches the trace", () => {
  const m = fixture();
  m.walls = [wall("east", [2140, -2000], [2140, 2000])];
  const z = {
    ...room(),
    width: 4140,
    depth: 3800,
    printedClearMm: { width: 4000 },
  };
  const adjusted = alignArrayExtent(m, z);
  assert.equal(adjusted.width, 4000);
  assert.equal(adjusted.center[0] + adjusted.width / 2, 2090);
  assert.equal(adjusted.depth, z.depth);
  m.walls[0] = wall("east", [2180, -2000], [2180, 2000]);
  assert.equal(alignArrayExtent(m, z), z);
});

test("an inferred wall end can move along a perpendicular exterior host only within its footprint", () => {
  const m = fixture();
  m.walls.push(
    { ...wall("boundary", [-1800, -1800], [1800, -1800]), role: "exterior" },
    { ...wall("outside", [-1800, -1800], [-1800, -3000]), role: "exterior" },
  );
  assert.throws(() => adjustPartition(m, "west", 0, -55, ref, "pdf-dimension"));
  const fitted = adjustPartition(m, "west", 0, 55, ref, "pdf-dimension");
  assert.deepEqual(fitted.walls.slice(-2), m.walls.slice(-2));
  assert.equal(fitted.walls[0].start[0], -1745);
});

test("a small partition adjustment must stay entirely on the thicker end with no opening at the joint", () => {
  const m = fixture();
  m.openings = [];
  m.walls = [
    wall("divider", [0, 0], [0, 2000]),
    {
      ...wall("host", [0, 2000], [0, 4000]),
      role: "courtyard",
      thickness: 160,
    },
  ];
  const move = (dx: number) =>
    adjustPartition(m, "divider", 0, dx, ref, "enclosed-end");
  assert.equal(move(29).walls[0].start[0], 29);
  assert.deepEqual(move(29).walls[1], m.walls[1]);
  assert.throws(() => move(31));
  m.openings = [{ ...fixture().openings[0], wallId: "host", offset: 0 }];
  assert.throws(() => move(29));
});
