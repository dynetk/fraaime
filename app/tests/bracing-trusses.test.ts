import { test } from "node:test";
import assert from "node:assert/strict";
import { blankModel, ModelSchema, type BuildingModel } from "../src/lib/model";
import { horizontalBracing, HB_SPACING } from "../src/lib/horizontal-bracing";
import {
  wallFraming,
  modelWallFraming,
  editWallMember,
} from "../src/lib/framing";
import {
  generateTrusses,
  modelTrusses,
  memberLength,
  withoutTrussCoverage,
  zoneFitsFloor,
  type Zone,
  TRUSS_DEPTH,
  TRUSS_SPACING,
  TRUSS_WIDTH,
  zoneLocal,
  fitZoneToWallFaces,
  unsupportedTrussEnds,
} from "../src/lib/trusses";
import { surfaceTrusses } from "../src/lib/preview-trusses";
import { MOCK_ESTIMATE_SETTINGS } from "../src/lib/estimate-settings";
import { buildEstimate, estimateCsv } from "../src/lib/estimate";
import { currentModelSnapshot } from "../src/lib/model-snapshot";
import { transformElement, removeElement } from "../src/lib/editing";
import {
  previewRoomTrusses,
  individualHeightNeeded,
} from "../src/lib/truss-review";
import { reviewRoomHeights } from "../src/lib/truss-height-review";
const base = { evidence: [], inferred: true };
function fixture(): BuildingModel {
  return {
    ...blankModel(),
    levels: [
      {
        ...base,
        id: "L1",
        label: "Ground",
        elevation: 0,
        height: 3048,
        outline: [
          [-10000, -10000],
          [10000, -10000],
          [10000, 10000],
          [-10000, 10000],
        ],
        voids: [],
      },
    ],
    walls: [
      {
        ...base,
        id: "W",
        label: "Wall",
        levelId: "L1",
        start: [-5000, -5000],
        end: [5000, -5000],
        height: 3048,
        thickness: 152.4,
      },
    ],
  };
}
function zone(p: Partial<Zone> = {}): Zone {
  return {
    ...base,
    id: "Z",
    roomId: "R",
    label: "Room",
    levelId: "L1",
    center: [0, 0],
    width: 3048,
    depth: 3657.6,
    rotation: 0,
    ceilingHeight: 2743.2,
    kind: "ceiling",
    upperLevelId: null,
    confirmed: true,
    ...p,
  };
}
function support(m: BuildingModel, z: Zone) {
  const alongX =
    z.spanAxis === "width" || (z.spanAxis !== "depth" && z.width <= z.depth);
  const span = alongX ? z.width : z.depth,
    across = alongX ? z.depth : z.width;
  for (const side of [-1, 1]) {
    const angle = (z.rotation * Math.PI) / 180 + (alongX ? 0 : Math.PI / 2);
    const at = (u: number, v: number): [number, number] => [
      z.center[0] + u * Math.cos(angle) - v * Math.sin(angle),
      z.center[1] + u * Math.sin(angle) + v * Math.cos(angle),
    ];
    m.walls.push({
      ...base,
      id: `support-${side}`,
      label: "Supporting face",
      levelId: z.levelId,
      start: at(side * (span / 2 + 50), -across / 2 - 100),
      end: at(side * (span / 2 + 50), across / 2 + 100),
      height: 4000,
      thickness: 100,
    });
  }
}
const transform = { dx: 0, dy: 0, dz: 0, rotation: 0, sx: 1, sy: 1, sz: 1 };
test("HB continuous at 4-foot centerline increments, only below top track; vertical grid unchanged", () => {
  for (const height of [1000, 1219.2, 2438.4, 3657.6, 4000]) {
    const m = fixture(),
      w = { ...m.walls[0], height },
      original = wallFraming(w, [], 406.4),
      hb = horizontalBracing(w, [], original);
    for (const p of hb) {
      assert.equal(p.kind, "brace");
      assert.equal(p.width, 10000);
      assert(p.y + 19 < height - 38 + 1e-6);
      assert(
        Math.abs(
          (p.y - 19) / HB_SPACING - Math.round((p.y - 19) / HB_SPACING),
        ) < 1e-6,
      );
    }
    m.walls = [w];
    const all = modelWallFraming(m, 406.4).get("W")!;
    assert.deepEqual(
      all.filter((p) => p.kind === "stud").map((p) => p.x),
      original.filter((p) => p.kind === "stud").map((p) => p.x),
    );
  }
});
test("HB clips doors, window sills and full header envelope; no moved rows or stud cuts", () => {
  const m = fixture(),
    w = m.walls[0];
  w.start = [0, 0];
  w.end = [5000, 0];
  w.height = 4000;
  m.openings = [
    {
      ...base,
      id: "D",
      label: "Door",
      kind: "door",
      tag: "D",
      wallId: "W",
      levelId: "L1",
      offset: 1000,
      width: 900,
      height: 2440,
      sill: 0,
      operation: "",
    },
    {
      ...base,
      id: "N",
      label: "Window",
      kind: "window",
      tag: "N",
      wallId: "W",
      levelId: "L1",
      offset: 3000,
      width: 1000,
      height: 800,
      sill: 1250,
      operation: "",
    },
  ];
  const hb = horizontalBracing(
    w,
    m.openings,
    wallFraming(w, m.openings, 406.4),
  );
  const first = hb.filter((p) => Math.abs(p.y - 1238.2) < 0.001);
  assert.deepEqual(
    first.map((p) => [p.x - p.width / 2, p.x + p.width / 2]),
    [
      [0, 1000],
      [1900, 3000],
      [4000, 5000],
    ],
  );
  const second = hb.filter((p) => Math.abs(p.y - 2457.4) < 0.001);
  assert(
    second.every((p) => p.x + p.width / 2 <= 1000 || p.x - p.width / 2 >= 1900),
  );
});
test("HB clips sloping top track instead of resizing wall or shifting rows", () => {
  const w = {
    ...fixture().walls[0],
    start: [0, 0],
    end: [5000, 0],
    height: 4000,
    topProfile: [
      [0, 1500],
      [1, 4000],
    ] as [number, number][],
  };
  const pieces = horizontalBracing(w, [], wallFraming(w, [], 406.4));
  assert(pieces.some((p) => p.width < 5000));
  assert(pieces.every((p) => p.height === 38));
});
test("trusses use exact depth, shorter span, 24-inch grid plus final gap and all web lengths", () => {
  for (const rotation of [0, 35, 90])
    for (const width of [3048, 4200]) {
      const z = zone({ rotation, width }),
        members = generateTrusses(z),
        groups = [...new Set(members.map((m) => m.trussId))];
      const bottoms = groups.map((id) =>
        members.find((m) => m.trussId === id && m.role === "bottom chord")!,
      );
      assert(
        bottoms.every(
          (m) => Math.abs(memberLength(m) - Math.min(z.width, z.depth)) < 1e-6,
        ),
      );
      const heights = members.flatMap((m) => [m.start[1], m.end[1]]);
      assert.equal(Math.min(...heights) - 19, z.ceilingHeight);
      assert.equal(Math.max(...heights) + 19, z.ceilingHeight + TRUSS_DEPTH);
      for (let i = 1; i < bottoms.length; i++) {
        const distance = Math.hypot(
          ...bottoms[i].start.map((v, k) => v - bottoms[i - 1].start[k]),
        );
        assert(distance <= TRUSS_SPACING + 1e-6);
        if (i < bottoms.length - 1)
          assert(Math.abs(distance - TRUSS_SPACING) < 1e-6);
      }
      for (const m of members) {
        assert(memberLength(m) > 0);
        assert(
          ["top chord", "bottom chord", "diagonal", "vertical"].includes(
            m.role,
          ),
        );
      }
    }
});
test("shared assemblies counted once, slab and unconfirmed zones excluded, overlaps surfaced", () => {
  const m = fixture();
  m.levels.push({ ...m.levels[0], id: "L2", elevation: 3149.6 });
  m.trussZones = [
    zone({ kind: "shared-floor-ceiling", upperLevelId: "L2" }),
    zone({ id: "duplicate" }),
  ];
  support(m, m.trussZones[0]);
  const result = modelTrusses(m);
  assert.equal(result.members.length, generateTrusses(m.trussZones[0]).length);
  assert.match(result.warnings.join(" "), /double counting/);
  m.trussZones = [
    zone({ kind: "slab-on-grade" }),
    zone({ id: "draft", confirmed: false }),
  ];
  assert.equal(modelTrusses(m).members.length, 0);
});
test("a slab leaves the ceiling, shared upper floor and wall panels intact", () => {
  const m = fixture();
  m.levels.push({ ...m.levels[0], id: "L2", elevation: 3149.6 });
  support(m, zone());
  for (const z of [
    zone(),
    zone({ kind: "shared-floor-ceiling", upperLevelId: "L2" }),
  ]) {
    m.trussZones = [z];
    const slab = buildEstimate(m);
    const original = buildEstimate(m, {
      ...slab.settings,
      concreteSlab: false,
    });
    assert.ok(original.framingQuantities.trussCount > 0);
    assert.deepEqual(slab.framingQuantities, original.framingQuantities);
    assert.deepEqual(slab.wallPanels, original.wallPanels);
  }
});

test("a confirmed shared room replaces the upper preview even with a different floor datum", () => {
  const m = fixture();
  const upper = {
    ...m.levels[0],
    id: "L2",
    elevation: 3600,
    outline: [
      [-1500, -1800],
      [1500, -1800],
      [1500, 1800],
      [-1500, 1800],
    ],
  };
  m.levels.push(upper);
  const z = zone({ kind: "shared-floor-ceiling", upperLevelId: upper.id });
  support(m, z);
  assert.ok(surfaceTrusses(m, upper, 406.4).length);
  m.trussZones = [z];
  const e = buildEstimate(m, {
    ...MOCK_ESTIMATE_SETTINGS,
    includeFloorFraming: true,
  });
  assert.ok(e.framingQuantities.trussCount > 0);
  assert.equal(e.framingQuantities.previewTrusses.floor, 0);
  assert.equal(e.floorArea, 0);
  assert.deepEqual(surfaceTrusses(m, upper, 406.4), []);
});

test("a saved truss moved to the slab is excluded as a unit and restored when unchecked", () => {
  const m = fixture();
  m.trussZones = [zone()];
  support(m, zone());
  const first = modelTrusses(m).members[0].trussId;
  const moved = transformElement(m, first, {
    ...transform,
    dy: -zone().ceilingHeight,
  });
  moved.estimate = { ...MOCK_ESTIMATE_SETTINGS, concreteSlab: false };
  const original = modelTrusses(moved).members;
  assert.ok(original.some((v) => v.trussId === first));
  const saved = currentModelSnapshot(moved);
  saved.estimate!.concreteSlab = true;
  const slab = currentModelSnapshot(saved);
  assert.deepEqual(
    modelTrusses(slab).members,
    original.filter((v) => v.trussId !== first),
  );
  assert.equal(
    slab.framingQuantities!.trussCount,
    saved.framingQuantities!.trussCount - 1,
  );
  slab.estimate!.concreteSlab = false;
  assert.deepEqual(modelTrusses(slab).members, original);
});

test("voids, nonrectangular footprint crossings and wall collisions cannot create trusses", () => {
  const m = fixture();
  m.trussZones = [zone()];
  m.levels[0].voids = [
    [
      [-100, -100],
      [100, -100],
      [100, 100],
      [-100, 100],
    ],
  ];
  assert(!zoneFitsFloor(m.trussZones[0], m.levels[0]));
  assert.equal(modelTrusses(m).members.length, 0);
  m.levels[0].voids = [];
  m.walls[0].start = [0, -5000];
  m.walls[0].end = [0, 5000];
  assert.match(modelTrusses(m).warnings.join(" "), /intersects wall/);
});
test("legacy members clipped spatially only where replaced; pitched roofs above remain", () => {
  const m = fixture();
  m.trussZones = [zone({ width: 2000, depth: 2000 })];
  support(m, m.trussZones[0]);
  const lines = [{ start: [-3000, 2800, 0], end: [3000, 2800, 0] }];
  assert.deepEqual(
    withoutTrussCoverage(m, lines).map((l) => [l.start[0], l.end[0]]),
    [
      [-3000, -1000],
      [1000, 3000],
    ],
  );
  const high = [{ start: [-3000, 5000, 0], end: [3000, 5000, 0] }];
  assert.deepEqual(withoutTrussCoverage(m, high), high);
  m.trussZones = [zone({ kind: "slab-on-grade", width: 2000, depth: 2000 })];
  assert.equal(
    withoutTrussCoverage(m, [{ start: [-500, 0, 0], end: [500, 0, 0] }]).length,
    0,
  );
});
test("editing truss members and whole assemblies survives reload and export; deletes stay deleted", () => {
  let m = fixture();
  m.trussZones = [zone()];
  support(m, m.trussZones[0]);
  const before = modelTrusses(m).members,
    member = before.find((m) => m.role === "diagonal")!;
  m = transformElement(m, member.id, { ...transform, dx: 20, sx: 1.2 });
  const changed = modelTrusses(m).members.find((v) => v.id === member.id)!;
  assert(Math.abs(memberLength(changed) / memberLength(member) - 1.2) < 1e-6);
  const group = before[0].trussId;
  m = transformElement(m, group, { ...transform, dy: 20 });
  m = removeElement(m, member.id);
  m = ModelSchema.parse(JSON.parse(JSON.stringify(currentModelSnapshot(m))));
  assert(!modelTrusses(m).members.some((v) => v.id === member.id));
  assert.equal(m.framingQuantities!.trussMemberCount, before.length - 1);
  assert.equal(
    m.framingQuantities!.trussLinearFeet,
    buildEstimate(m).framingQuantities.trussLinearFeet,
  );
  for (const id of [...new Set(modelTrusses(m).members.map((v) => v.trussId))])
    m = removeElement(m, id);
  assert.equal(
    modelTrusses(ModelSchema.parse(JSON.parse(JSON.stringify(m)))).members
      .length,
    0,
  );
});
test("HB edits retain correct length and panel totals, new quantities are not priced", () => {
  const m = fixture(),
    before = buildEstimate(m),
    pieces = modelWallFraming(m, 406.4).get("W")!,
    i = pieces.findIndex((p) => p.kind === "brace");
  let edit = editWallMember(m, "W", i, 406.4);
  assert.equal(
    buildEstimate(edit.model).wallPanels[0].totalLinearFeet,
    before.wallPanels[0].totalLinearFeet,
  );
  const changed = transformElement(edit.model, edit.id, {
    ...transform,
    sx: 0.5,
  });
  const after = buildEstimate(changed);
  assert(
    after.framingQuantities.bracingLinearFeet <
      before.framingQuantities.bracingLinearFeet,
  );
  assert.equal(after.total, before.total);
  changed.trussZones = [zone()];
  support(changed, changed.trussZones[0]);
  const withWalls = buildEstimate({ ...changed, trussZones: [] });
  const final = buildEstimate(changed);
  assert.equal(final.total, withWalls.total);
  assert(final.framingQuantities.trussLinearFeet > 0);
  assert.match(
    estimateCsv(final, null, true),
    /Quantity only - pricing pending/,
  );
});

test("legacy material AND labor scope is replaced inside a truss zone", async () => {
  const { legacyFramingArea } = await import("../src/lib/trusses");
  const m = fixture();
  m.trussZones = [zone({ width: 2000, depth: 2000 })];
  support(m, m.trussZones[0]);
  const surface = [
    [-2000, 2800, -2000],
    [2000, 2800, -2000],
    [2000, 2800, 2000],
    [-2000, 2800, 2000],
  ];
  assert.equal(legacyFramingArea(m, surface), 12000000);
  assert.equal(
    legacyFramingArea(
      m,
      surface.map((p) => [p[0], 5000, p[2]]),
    ),
    16000000,
  );
});
test("older custom wall upgrade adds only HB, is idempotent, and respects intentional deletion", async () => {
  const { addBracingToCustomWalls } = await import("../src/lib/framing");
  const frozen = editWallMember(fixture(), "W", 0, 406.4).model;
  const old = structuredClone(frozen);
  old.components = old.components.filter((c) => c.kind !== "brace");
  old.framingAssemblies![0].componentIds = old.components.map((c) => c.id);
  delete old.framingAssemblies![0].bracingVersion;
  const updated = addBracingToCustomWalls(old);
  assert.deepEqual(
    updated.components.filter((c) => c.kind !== "brace"),
    old.components,
  );
  assert(updated.components.some((c) => c.kind === "brace"));
  assert.deepEqual(addBracingToCustomWalls(updated), updated);
  const brace = updated.components.find((c) => c.kind === "brace")!;
  const deleted = removeElement(updated, brace.id);
  assert.deepEqual(addBracingToCustomWalls(deleted), deleted);
});

test("a short final edge gap never adds an overlapping extra truss", () => {
  for (const rotation of [0, 35, 90]) {
    const z = zone({
      width: 3000,
      depth: 5 * TRUSS_SPACING + TRUSS_WIDTH + 20,
      rotation,
    });
    const chords = generateTrusses(z).filter((m) => m.role === "bottom chord");
    const stations = chords
      .map((m) => zoneLocal(z, [m.start[0], m.start[2]])[1])
      .sort((a, b) => a - b);
    assert.equal(stations.length, 6);
    for (let i = 1; i < stations.length; i++)
      assert(Math.abs(stations[i] - stations[i - 1] - TRUSS_SPACING) < 1e-6);
    assert(z.depth / 2 - stations.at(-1)! <= TRUSS_SPACING);
    assert(stations[0] + z.depth / 2 <= TRUSS_SPACING);
  }
  // A narrow zone fits one member, not two overlapping edge members.
  assert.equal(
    generateTrusses(zone({ width: 100, depth: 120 })).filter(
      (m) => m.role === "bottom chord",
    ).length,
    1,
  );
});

test("floating full-room spans and open subdivision seams are excluded; fitting never invents support", () => {
  const m = fixture(),
    z = zone();
  m.trussZones = [z];
  assert.equal(modelTrusses(m).members.length, 0);
  assert.match(modelTrusses(m).warnings.join(" "), /open room\/zone seam/);
  assert.throws(() => fitZoneToWallFaces(m, z), /No continuous/);
  support(m, z);
  assert.equal(unsupportedTrussEnds(m, z), 0);
  assert(modelTrusses(m).members.length > 0);
  const small = { ...z, width: z.width - 200 };
  m.trussZones = [small];
  assert.equal(modelTrusses(m).members.length, 0);
  const fitted = fitZoneToWallFaces(m, small);
  assert.equal(fitted.confirmed, false);
  assert(Math.abs(fitted.width - z.width) < 1e-6);
  assert.deepEqual(fitted.center, z.center);
  assert.equal(unsupportedTrussEnds(m, { ...fitted, confirmed: true }), 0);
  m.trussZones = [
    { ...z, width: z.width / 2, center: [-z.width / 4, 0] },
    { ...z, id: "other-half", width: z.width / 2, center: [z.width / 4, 0] },
  ];
  assert.equal(modelTrusses(m).members.length, 0);
});
test("moved custom chord cannot keep stale quantity approval; full geometry edits persist", () => {
  const m = fixture(),
    z = zone();
  m.trussZones = [z];
  support(m, z);
  const first = generateTrusses(z)[0];
  const edited = transformElement(m, first.id, { ...transform, dx: 25 });
  assert(edited.trussZones![0].members?.length);
  assert.equal(modelTrusses(edited).members.length, 0);
  assert.equal(
    currentModelSnapshot(edited).framingQuantities!.trussLinearFeet,
    0,
  );
  assert.deepEqual(
    ModelSchema.parse(JSON.parse(JSON.stringify(edited))).trussZones,
    edited.trussZones,
  );
});

test("continuous room merge removes an unsupported seam but cannot fill an L-shaped gap", async () => {
  const { mergeRoomZones } = await import("../src/lib/trusses");
  const m = fixture(),
    z = zone();
  support(m, z);
  m.trussZones = [
    { ...z, width: z.width / 2, center: [-z.width / 4, 0] },
    { ...z, id: "right", width: z.width / 2, center: [z.width / 4, 0] },
  ];
  const merged = mergeRoomZones(m, z.id, "right");
  assert.equal(merged.trussZones!.length, 1);
  assert.equal(merged.trussZones![0].width, z.width);
  assert.equal(merged.trussZones![0].confirmed, false);
  merged.trussZones![0].confirmed = true;
  assert(modelTrusses(merged).members.length > 0);
  m.trussZones[1].depth /= 2;
  assert.throws(() => mergeRoomZones(m, z.id, "right"), /full rectangle/);
});

test("unknown ceiling height retains an editable outline but never generates quantities even if confirmed", () => {
  const m = fixture();
  m.trussZones = [
    zone({ heightUnresolved: true, ceilingHeight: 0, confirmed: true }),
  ];
  assert.equal(generateTrusses(m.trussZones[0]).length, 0);
  assert.equal(modelTrusses(m).members.length, 0);
  assert.match(modelTrusses(m).warnings.join(" "), /ceiling height required/);
  assert.equal(currentModelSnapshot(m).framingQuantities!.trussLinearFeet, 0);
});

test("reviewed bulk heights fill only selected unresolved rooms and persist their basis in exports", () => {
  const m = fixture(),
    z = zone({ confirmed: false, ceilingHeight: 0, heightUnresolved: true });
  m.trussZones = [
    z,
    zone({ id: "known", confirmed: false, ceilingHeight: 2500 }),
    zone({
      id: "unselected",
      confirmed: false,
      heightUnresolved: true,
      ceilingHeight: 0,
    }),
    zone({
      id: "manual",
      members: [],
      heightUnresolved: true,
      ceilingHeight: 0,
    }),
    zone({ id: "reviewed" }),
    zone({
      id: "other-floor",
      levelId: "L2",
      confirmed: false,
      heightUnresolved: true,
      ceilingHeight: 0,
    }),
  ];
  m.issues.push({
    id: "missing",
    elementId: z.id,
    severity: "warning",
    message: "Room: ceiling height required.",
    resolved: false,
    resolution: "",
  });
  const before = structuredClone(m);
  const r = reviewRoomHeights(m, {
    levelId: "L1",
    zoneIds: ["Z", "known", "manual", "reviewed", "other-floor"],
    heightMm: 2743.2,
    basis: "floor-model",
    note: "Section A4.00 checked",
    generate: false,
  });
  assert.deepEqual(m, before);
  assert.equal(r.heightsApplied, 1);
  assert.equal(r.model.trussZones![0].heightUnresolved, false);
  assert.equal(r.model.trussZones![0].confirmed, false);
  assert.deepEqual(r.model.trussZones!.slice(1), m.trussZones.slice(1));
  assert.equal(r.model.issues.at(-1)!.resolved, true);
  const snapshot = currentModelSnapshot(r.model);
  assert.equal(
    snapshot.trussZones![0].heightReview?.note,
    "Section A4.00 checked",
  );
  assert.deepEqual(
    ModelSchema.parse(JSON.parse(JSON.stringify(snapshot))).trussZones,
    snapshot.trussZones,
  );
});
test("reviewed rooms generate only after fitting real modeled faces; unsupported rooms retain useful heights", () => {
  const m = fixture(),
    z = zone({ confirmed: false, ceilingHeight: 0, heightUnresolved: true });
  support(m, z);
  m.trussZones = [
    { ...z, width: z.width - 200 },
    zone({
      id: "floating",
      label: "Floating",
      confirmed: false,
      center: [7000, 0],
      heightUnresolved: true,
      ceilingHeight: 0,
    }),
  ];
  const r = reviewRoomHeights(m, {
    levelId: "L1",
    zoneIds: ["Z", "floating"],
    heightMm: 2743.2,
    basis: "reviewer-entered",
    note: "Reviewed ceiling section",
    generate: true,
  });
  assert.equal(r.heightsApplied, 2);
  assert.equal(r.generatedRooms, 1);
  assert.equal(r.messages.length, 1);
  assert.equal(r.model.trussZones![0].width, z.width);
  assert.equal(r.model.trussZones![1].ceilingHeight, 2743.2);
  assert.equal(r.model.trussZones![1].confirmed, false);
  assert(modelTrusses(r.model).members.length > 0);
  assert(currentModelSnapshot(r.model).framingQuantities!.trussLinearFeet > 0);
  assert.deepEqual(r.model.walls, m.walls);
  assert.throws(
    () =>
      reviewRoomHeights(m, {
        levelId: "L1",
        zoneIds: ["Z"],
        heightMm: 0,
        basis: "floor-model",
        note: "Test",
        generate: false,
      }),
    /greater than zero/,
  );
});
test("bulk confirmation cannot displace an existing accepted truss assembly on overlap", () => {
  const m = fixture(),
    z = zone();
  support(m, z);
  m.trussZones = [
    {
      ...z,
      id: "candidate",
      confirmed: false,
      heightUnresolved: true,
      ceilingHeight: 0,
    },
    z,
  ];
  const before = modelTrusses(m);
  const r = reviewRoomHeights(m, {
    levelId: "L1",
    zoneIds: ["candidate"],
    heightMm: z.ceilingHeight,
    basis: "reviewer-entered",
    note: "Source reviewed",
    generate: true,
  });
  assert.equal(r.generatedRooms, 0);
  assert.match(r.messages[0], /overlaps/);
  assert.deepEqual(modelTrusses(r.model).members, before.members);
});

test("guided preview needs no note, preserves source heights, and makes no changes before apply", () => {
  const m = fixture(),
    z = zone({ confirmed: false });
  support(m, z);
  m.trussZones = [z];
  const before = structuredClone(m);
  const r = previewRoomTrusses(m, {
    levelId: "L1",
    zoneIds: ["Z"],
    suggestedHeightMm: null,
    overrides: { Z: 1000 },
  });
  assert.deepEqual(m, before);
  assert.equal(r.ready, 1);
  assert.equal(r.rooms[0].origin, "detected");
  assert.equal(r.model.trussZones![0].ceilingHeight, z.ceilingHeight);
  assert.equal(r.model.trussZones![0].heightReview, undefined);
  assert(r.memberCount > 0);
  assert.equal(modelTrusses(m).members.length, 0);
  assert.equal(
    currentModelSnapshot(r.model).framingQuantities!.trussMemberCount,
    r.memberCount,
  );
});
test("guided preview records suggested height provenance and leaves failed rooms untouched", () => {
  const m = fixture(),
    z = zone({ confirmed: false, heightUnresolved: true, ceilingHeight: 0 });
  support(m, z);
  m.trussZones = [z, { ...z, id: "floating", center: [7000, 0] }];
  const r = previewRoomTrusses(m, {
    levelId: "L1",
    zoneIds: ["Z", "floating"],
    suggestedHeightMm: 3048,
    overrides: {},
  });
  assert.equal(r.ready, 1);
  assert.equal(r.rooms[0].origin, "suggested");
  assert.equal(r.rooms[1].status, "geometry-needed");
  assert.deepEqual(r.model.trussZones![1], m.trussZones[1]);
  assert.equal(r.model.trussZones![0].heightReview?.basis, "floor-model");
  assert.match(
    r.model.trussZones![0].heightReview!.note,
    /not established by extraction/,
  );
  assert.equal(m.trussZones[0].heightUnresolved, true);
});
test("garages and exceptional ceilings require individual heights, without blocking other rooms", () => {
  const m = fixture(),
    z = zone({
      confirmed: false,
      heightUnresolved: true,
      ceilingHeight: 0,
      label: "Garage — unconfirmed",
    });
  support(m, z);
  m.trussZones = [z];
  assert(individualHeightNeeded(z));
  assert(
    individualHeightNeeded({
      ...z,
      label: "Bedroom",
      evidence: [
        {
          planId: "p",
          page: 1,
          sheet: "A4",
          region: null,
          note: "Dropped ceiling shown in section",
        },
      ],
    }),
  );
  assert(!individualHeightNeeded({ ...z, label: "Bedroom" }));
  const options = {
    levelId: "L1",
    zoneIds: ["Z"],
    suggestedHeightMm: 3048,
    overrides: {},
  };
  const r = previewRoomTrusses(m, options);
  assert.equal(r.ready, 0);
  assert.equal(r.rooms[0].status, "height-needed");
  assert.equal(r.rooms[0].name, "Garage");
  const explicit = previewRoomTrusses(m, {
    ...options,
    overrides: { Z: 2743.2 },
  });
  assert.equal(explicit.ready, 1);
  assert.equal(explicit.rooms[0].origin, "entered");
  assert.equal(
    explicit.model.trussZones![0].heightReview?.basis,
    "reviewer-entered",
  );
});
test("invalid height produces a useful preview result; edited common height is marked user-entered", () => {
  const m = fixture(),
    z = zone({ confirmed: false, heightUnresolved: true, ceilingHeight: 0 });
  support(m, z);
  m.trussZones = [z];
  for (const h of [null, NaN, -1, 0, 30001]) {
    const r = previewRoomTrusses(m, {
      levelId: "L1",
      zoneIds: ["Z"],
      suggestedHeightMm: h,
      overrides: {},
    });
    assert.equal(r.rooms[0].status, "height-needed");
    assert.equal(r.ready, 0);
    assert.deepEqual(r.model, m);
  }
  const r = previewRoomTrusses(m, {
    levelId: "L1",
    zoneIds: ["Z"],
    suggestedHeightMm: 2743.2,
    suggestedBasis: "reviewer-entered",
    overrides: {},
  });
  assert.equal(r.rooms[0].origin, "entered");
  assert.equal(r.model.trussZones![0].heightReview?.basis, "reviewer-entered");
});

test("a wall fit checks the original printed span and cross dimension, including rotated rooms", () => {
  for (const rotation of [0, 90]) {
    const m = fixture(),
      z = zone({ rotation, confirmed: false, printedClearMm: { width: 3048 } });
    support(m, { ...z, width: 3128 });
    m.trussZones = [z];
    const options = {
      levelId: "L1",
      zoneIds: ["Z"],
      suggestedHeightMm: null,
      overrides: {},
    };
    const blocked = previewRoomTrusses(m, options);
    assert.equal(blocked.trussCount, 0);
    assert.match(blocked.rooms[0].message, /drawing gives 120.0 in/);
    assert.deepEqual(blocked.model, m);
    z.printedClearMm = { width: 3128 - 25.4 };
    const ok = previewRoomTrusses(m, options);
    assert.equal(ok.ready, 1);
    assert(ok.trussCount > 0);
    assert.equal(
      currentModelSnapshot(ok.model).framingQuantities!.trussCount,
      ok.trussCount,
    );
    z.printedClearMm.depth = z.depth + 30;
    assert.equal(previewRoomTrusses(m, options).ready, 0);
  }
});
test("estimated heights stay separate from measured and floor heights and can be corrected in preview", () => {
  const m = fixture(),
    z = zone({ confirmed: false, heightEstimated: true });
  support(m, z);
  m.trussZones = [z];
  const options = {
    levelId: "L1",
    zoneIds: ["Z"],
    suggestedHeightMm: 3100,
    overrides: {},
  };
  assert(individualHeightNeeded(z, m));
  const estimate = previewRoomTrusses(m, options);
  assert.equal(estimate.rooms[0].origin, "estimated");
  assert.equal(estimate.rooms[0].heightMm, z.ceilingHeight);
  assert.equal(estimate.ready, 1);
  const corrected = previewRoomTrusses(m, {
    ...options,
    overrides: { Z: 2800 },
  });
  const saved = ModelSchema.parse(JSON.parse(JSON.stringify(corrected.model)));
  assert.equal(corrected.rooms[0].origin, "entered");
  assert.equal(saved.trussZones![0].ceilingHeight, 2800);
  assert.equal(saved.trussZones![0].heightReview?.basis, "reviewer-entered");
  assert(!individualHeightNeeded(saved.trussZones![0], saved));
  assert.equal(z.ceilingHeight, 2743.2);
  assert.equal(z.confirmed, false);
  assert.equal(
    previewRoomTrusses(m, { ...options, overrides: { Z: 0 } }).ready,
    0,
  );
});

test("previous room drafts use compiler evidence for estimates and rounded printed sizes", () => {
  const m = fixture(),
    z = zone({ confirmed: false });
  support(m, z);
  m.trussZones = [z];
  const issue = {
    id: "rooms-test-1",
    severity: "warning" as const,
    elementId: z.id,
    resolved: false,
    resolution: "",
    message:
      "Room: the ceiling height is a graphical estimate. Verify the local datum against a dimensioned section.",
  };
  m.issues = [issue];
  assert(individualHeightNeeded(z, m));
  m.issues.push({
    ...issue,
    id: "rooms-test-2",
    message:
      "Room: traced width 10.00 ft differs from printed clear width 9.70 ft. Correct walls/room against the source before confirmation.",
  });
  assert.throws(() => fitZoneToWallFaces(m, z), /drawing gives/);
  m.issues[1].resolved = true;
  assert.equal(fitZoneToWallFaces(m, z).width, z.width);
});

test("merging split rooms drops part dimensions and keeps estimates reviewable", async () => {
  const { mergeRoomZones } = await import("../src/lib/trusses");
  const m = fixture(),
    z = zone({
      confirmed: false,
      printedClearMm: { width: 1524 },
      width: 1524,
    });
  m.trussZones = [
    { ...z, center: [-762, 0] },
    { ...z, id: "east", center: [762, 0], heightEstimated: true },
  ];
  const merged = mergeRoomZones(m, z.id, "east");
  const joined = merged.trussZones![0];
  assert(individualHeightNeeded(joined, merged));
  assert.equal(joined.printedClearMm?.width, undefined);
  support(merged, joined);
  assert.equal(fitZoneToWallFaces(merged, joined).width, 3048);
});

test("missing ends distinguish low walls, clipped corners and possible open seams without creating bearing", () => {
  const m = fixture(),
    z = zone();
  support(m, z);
  const w = m.walls.at(-1)!;
  const h = w.height;
  w.height = z.ceilingHeight - 200;
  assert.throws(() => fitZoneToWallFaces(m, z), /wall top/);
  w.height = h;
  w.start[1] += 180;
  assert.throws(() => fitZoneToWallFaces(m, z), /room corners/);
  m.walls.pop();
  m.trussZones = [z, zone({ id: "neighbor", center: [z.width, 0] })];
  assert.throws(() => fitZoneToWallFaces(m, z), /open edge/);
  assert.equal(modelTrusses(m).members.length, 0);
});
test("a short return stays excluded after a height review and reload", () => {
  const m = fixture(),
    z = zone({
      inferred: true,
      partialEnd: true,
      heightReview: { basis: "reviewer-entered", note: "Verified height" },
    });
  support(m, z);
  m.trussZones = [z];
  assert.throws(() => fitZoneToWallFaces(m, z), /short return/);
  assert.equal(modelTrusses(ModelSchema.parse(m)).members.length, 0);
});

test("fitting a room cannot expand into the open edge of an unconfirmed return", () => {
  const m = fixture(),
    z = zone({ width: 2900, confirmed: false });
  support(m, zone());
  m.trussZones = [
    z,
    zone({
      id: "return",
      center: [1950, 600],
      width: 1000,
      depth: 1300,
      confirmed: false,
      heightUnresolved: true,
    }),
  ];
  assert.throws(() => fitZoneToWallFaces(m, z), /overlap an adjacent room/);
  m.trussZones.pop();
  assert.equal(fitZoneToWallFaces(m, z).width, 3048);
});

import { reconcileContinuousRooms } from "../src/lib/continuous-rooms";
import { matchingHeightParts } from "../src/lib/truss-review";
const trace = (p: Partial<Zone> = {}) =>
  zone({
    confirmed: false,
    evidence: [
      { sheet: "A", page: 1, planId: "p", region: null, note: "Test plan" },
    ],
    ...p,
  });

test("continuous room parts share one short-direction span without bearing on their join", () => {
  const m = fixture();
  const left = trace({ width: 1524, center: [-762, 0] }),
    right = trace({ id: "right", width: 1524, center: [762, 0] });
  m.trussZones = [left, right];
  support(m, trace());
  const joined = reconcileContinuousRooms(m);
  assert.equal(joined.trussZones!.length, 1);
  const z = joined.trussZones![0];
  assert.equal(z.width, 3048);
  assert.equal(z.spanAxis, "width");
  assert.equal(modelTrusses(m).members.length, 0);
  const p = previewRoomTrusses(m, {
    levelId: "L1",
    zoneIds: [z.id],
    overrides: {},
    suggestedHeightMm: null,
  });
  assert.equal(p.ready, 1);
  assert.equal(unsupportedTrussEnds(p.model, p.model.trussZones![0]), 0);
});

test("gaps, conflicting dimensions, edited zones and ceiling steps never become a continuous room", () => {
  for (const change of [
    { center: [772, 0] as [number, number] },
    { ceilingHeight: 2500 },
    { heightUnresolved: true },
    { confirmed: true },
    { members: [] },
    { printedClearMm: { width: 1900 } },
    { roomId: "other" },
    { heightEstimated: true },
  ]) {
    const m = fixture();
    m.trussZones = [
      trace({ width: 1524, center: [-762, 0] }),
      trace({ id: "right", width: 1524, center: [762, 0], ...change }),
    ];
    support(m, trace());
    const before = structuredClone(m);
    assert.deepEqual(reconcileContinuousRooms(m), before);
  }
});

test("partial coverage retains the full footprint and only uses original supported stations", () => {
  const m = fixture(),
    z = trace();
  m.trussZones = [z];
  support(m, z);
  m.walls.at(-1)!.start[1] = -850;
  const original = generateTrusses({ ...z, confirmed: true }).filter(
    (x) => x.role === "bottom chord",
  );
  reconcileContinuousRooms(m);
  const zones = m.trussZones!;
  assert.equal(zones.length, 2);
  assert.ok(
    Math.abs(
      zones.reduce((a, b) => a + b.width * b.depth, 0) - z.width * z.depth,
    ) < 0.01,
  );
  assert.equal(zones[1].coverageBand, "remainder");
  assert.equal(zones[0].coverageBand, "supported");
  const preview = previewRoomTrusses(m, {
    levelId: "L1",
    zoneIds: zones.map((x) => x.id),
    suggestedHeightMm: null,
    overrides: {},
  });
  assert.equal(preview.ready, 1);
  const saved = ModelSchema.parse(JSON.parse(JSON.stringify(preview.model)));
  const chords = modelTrusses(saved).members.filter(
    (x) => x.role === "bottom chord",
  );
  assert.ok(chords.length >= 2 && chords.length < original.length);
  for (const c of chords)
    assert.ok(
      c.start[2] > -850 &&
        original.some((o) => Math.abs(o.start[2] - c.start[2]) < 0.001),
    );
  assert.equal(modelTrusses(m).members.length, 0);
});

test("partial runs cannot override measured dimensions, clearance warnings or manual edits", () => {
  for (const change of [
    { heightUnresolved: true },
    { members: [] },
    { confirmed: true },
    { partialEnd: true },
    { printedClearMm: { depth: 4000 } },
    { scaledClearMm: { width: 2900 } },
  ]) {
    const m = fixture(),
      z = trace(change);
    support(m, z);
    m.walls.at(-1)!.start[1] = -850;
    m.trussZones = [z];
    const before = structuredClone(m);
    assert.deepEqual(reconcileContinuousRooms(m), before);
  }
});

test("verified height copying targets only matching parts of the same flat room", () => {
  const m = fixture(),
    z = trace({ heightEstimated: true });
  m.roomMeasurements = [
    {
      levelId: "L1",
      roomId: z.roomId,
      label: "Study",
      ceilingType: "flat",
      ceilingHeightMm: z.ceilingHeight,
      heightEstimated: true,
      heightEvidence: [],
      evidence: z.evidence,
      note: "",
      kind: "ceiling",
      upperLevelId: null,
      parts: [],
    },
  ];
  m.trussZones = [
    z,
    ...[
      {},
      { roomId: "other" },
      { levelId: "L2" },
      { heightEstimated: false },
      { ceilingHeight: 2210 },
      { label: "WC" },
      { confirmed: true },
      { heightUnresolved: true },
      { coverageBand: "remainder" as const },
    ].map((q, i) => ({ ...z, id: "part" + i, ...q })),
  ];
  assert.deepEqual(
    matchingHeightParts(m, z).map((q) => q.id),
    ["part0"],
  );
  m.roomMeasurements[0].ceilingType = "variable";
  assert.deepEqual(matchingHeightParts(m, z), []);
});

test("an apparent wall at a shared room edge cannot support a separate recess", () => {
  const m = fixture();
  const recess = trace({ width: 350, depth: 900 });
  const rest = trace({
    id: "rest",
    width: 3000,
    center: [1675, 0],
    heightUnresolved: true,
  });
  m.trussZones = [recess, rest];
  support(m, recess);
  assert.doesNotThrow(() => fitZoneToWallFaces(m, recess));
  reconcileContinuousRooms(m);
  assert.equal(recess.partialEnd, true);
  assert.throws(() => fitZoneToWallFaces(m, recess), /adjoining part/);
  recess.confirmed = true;
  assert.equal(modelTrusses(m).members.length, 0);
});

test("parallel stepped strips follow the full room direction only with matching height and wall contact", () => {
  for (const mode of ["fit", "step", "seam", "edited", "no wall", "conflict"]) {
    const m = fixture();
    const piece = trace({
      width: 900,
      depth: 2100,
      center: [-1500, 0],
      ...(mode === "edited" ? { members: [] } : {}),
      ...(mode === "conflict" ? { printedClearMm: { depth: 2450 } } : {}),
    });
    const main = trace({
      id: "main",
      width: 3000,
      depth: 2400,
      center: [mode === "seam" ? 460 : 450, 0],
      ceilingHeight:
        mode === "step" ? piece.ceilingHeight - 100 : piece.ceilingHeight,
    });
    m.trussZones = [piece, main];
    if (mode !== "no wall") support(m, { ...piece, spanAxis: "depth" });
    reconcileContinuousRooms(m);
    assert.equal(piece.spanAxis, mode === "fit" ? "depth" : undefined, mode);
    assert.equal(modelTrusses(m).members.length, 0);
  }
});
test("a central field must be flanked to both outside stations before spanning between returns", () => {
  for (const gap of [0, 200]) {
    const m = fixture();
    const core = trace({ width: 2000, depth: 3200, center: [0, 0] });
    const wing = trace({
      id: "left",
      width: 1000,
      depth: 5000,
      center: [-1500, 0],
    });
    m.trussZones = [
      core,
      wing,
      { ...wing, id: "right", center: [1500, 900 + gap] },
    ];
    support(m, { ...core, spanAxis: "depth" });
    reconcileContinuousRooms(m);
    assert.equal(core.spanAxis, gap ? undefined : "depth");
  }
});

test("measured neighboring corners keep the union and never create a bearing edge", () => {
  for (const shift of [0, 10]) {
    const m = fixture();
    const a = trace({
      id: "a",
      roomId: "a",
      width: 1500,
      depth: 1000,
      center: [-1750, -1450],
      printedClearMm: { depth: 1000 },
    });
    const b = trace({
      id: "b",
      roomId: "b",
      width: 1000,
      depth: 1000,
      center: [-1500 + shift, 1328.8],
      printedClearMm: { depth: 1000 },
    });
    m.trussZones = [trace(), a, b];
    reconcileContinuousRooms(m);
    assert.equal(m.trussZones.length, shift ? 3 : 4);
    if (!shift) {
      const [main, , , passage] = m.trussZones;
      assert.equal(main.width, 2524);
      assert.equal(passage.width, 524);
      assert.equal(passage.depth, 1778.8);
      assert(main.partialEnd && passage.partialEnd);
      assert.equal(modelTrusses(m).members.length, 0);
    }
  }
});
