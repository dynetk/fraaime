import type { BuildingModel } from "./model";
import type { PageEvidence } from "./worker";
import type { RoofFeature } from "./roof-features";
import { roofRegistration } from "./skylight-matching";
import { roofOpenings } from "./roof-openings";
import { insideRing } from "./trusses";

type Roof = BuildingModel["roofs"][number];
type Ref = Roof["evidence"][number];
type Registration = NonNullable<ReturnType<typeof roofRegistration>>;
export type Drawing = { page: PageEvidence; kind: string; sheet: string };
const inch = 25.4;
const xy = ([x, , z]: number[]) => [x, z];
const mid = ([x, y, u, v]: number[], p: PageEvidence) => [
  ((x + u) * p.width) / 2,
  ((y + v) * p.height) / 2,
];
const distance = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);
function region(p: PageEvidence, a: number[], b: number[], pad = 8) {
  return [
    Math.min(a[0], b[0]) - pad,
    Math.min(a[1], b[1]) - pad,
    Math.max(a[0], b[0]) + pad,
    Math.max(a[1], b[1]) + pad,
  ].map((n, i) => Math.min(1, Math.max(0, n / (i % 2 ? p.height : p.width))));
}
function one(values: number[]) {
  return values.length && values.every((n) => n === values[0])
    ? values[0]
    : undefined;
}

// A grid coordinate has already been verified at opposite ends of each sheet.
// Require independently constrained scales in both directions before transferring a point.
export function alignPlans(from: PageEvidence, to: PageEvidence) {
  const axes = [0, 1].map((axis) => {
    const ties = (from.roofProfile?.grids ?? [])
      .filter((g) => g.axis === axis)
      .flatMap((g) => {
        const target = to.roofProfile?.grids.find(
          (h) => h.axis === axis && h.name === g.name,
        );
        return target ? [{ a: g.at, b: target.at }] : [];
      })
      .sort((a, b) => a.a - b.a);
    if (ties.length < 3) return;
    const l = ties[0],
      h = ties[ties.length - 1];
    if (h.a - l.a < 100) return;
    const scale = (h.b - l.b) / (h.a - l.a);
    const project = (x: number) => l.b + scale * (x - l.a);
    if (scale <= 0 || ties.some((t) => Math.abs(project(t.a) - t.b) > 2))
      return;
    return { scale, project };
  });
  const [x, y] = axes;
  if (!x || !y || Math.abs(x.scale / y.scale - 1) > 0.02) return;
  return (point: number[]) => [x.project(point[0]), y.project(point[1])];
}

function datum(drawings: Drawing[], label: string) {
  const re = new RegExp(
    "T\\.O\\.\\s+" +
      label +
      "\\s+F\\.F\\.\\s+(\\d+)['′]\\s*[-–]\\s*(\\d+)[\"″]",
    "gi",
  );
  return one(
    drawings.flatMap((d) =>
      Array.from(
        d.page.text.matchAll(re),
        (m) => Number(m[1]) * 12 + Number(m[2]),
      ),
    ),
  );
}

function chimneys(
  model: BuildingModel,
  roof: Roof,
  source: Ref,
  plan: PageEvidence,
  reg: Registration,
  drawings: Drawing[],
  notes: RoofFeature,
  offset: number,
  scale: number,
) {
  const candidates: RoofFeature[] = [];
  const heights: number[] = [],
    sectionDepths: number[] = [],
    widths: number[] = [];
  const evidence: Ref[] = [];
  // Read the vertical dimension beside the callout, never a height-exception note alone.
  for (const ref of notes.evidence) {
    const d = drawings.find((d) => d.page.page === ref.page);
    if (!d || !ref.region || !["section", "elevation"].includes(d.kind))
      continue;
    const p = d.page,
      g = p.drawingGeometry;
    if (!g) continue;
    const pos = mid(ref.region, p);
    const dims = g.marks.filter((m) => distance(pos, mid(m.region, p)) < 180);
    const vertical = dims
      .filter(
        (m) =>
          m.axis === 1 &&
          m.inches <= 240 &&
          distance(pos, mid(m.region, p)) < 100,
      )
      .sort(
        (a, b) =>
          distance(pos, mid(a.region, p)) - distance(pos, mid(b.region, p)),
      )[0];
    if (!vertical) continue;
    const at = mid(vertical.region, p);
    const line = g.runs.find(
      ([axis, x, a, b, pen]) =>
        axis === 1 &&
        pen < 0.5 &&
        Math.abs(x - at[0]) < 9 &&
        Math.abs((a + b) / 2 - at[1]) < 2,
    );
    if (!line) continue;
    const units = vertical.inches / (line[3] - line[2]);
    heights.push(vertical.inches);
    evidence.push({
      ...ref,
      region: region(p, pos, at, 28),
      note:
        d.kind === "section"
          ? "Chimney section and rise"
          : "Exterior elevation and rise",
    });
    if (d.kind === "elevation") {
      for (const m of dims.filter((m) => m.axis === 0)) {
        const [x, y] = mid(m.region, p);
        if (
          g.runs.some(
            ([k, t, a, b, w]) =>
              k === 0 &&
              w < 0.5 &&
              t <= line[2] &&
              Math.min(Math.abs(a - line[1]), Math.abs(b - line[1])) < 25 &&
              Math.abs(t - y) < 10 &&
              Math.abs((a + b) / 2 - x) < 2 &&
              Math.abs((b - a) * units - m.inches) < 1,
          )
        )
          widths.push(m.inches);
      }
    } else {
      // Outer faces of the shaft must start at the dimensioned top and cross the roof line.
      const faces = [
        ...new Set(
          g.runs
            .filter(
              ([k, t, a, b, w]) =>
                k === 1 &&
                w > 0.55 &&
                Math.abs(a - line[2]) < 1 &&
                b > line[3] &&
                Math.abs(t - at[0]) < 90,
            )
            .map((l) => l[1]),
        ),
      ];
      if (faces.length >= 2)
        sectionDepths.push((Math.max(...faces) - Math.min(...faces)) * units);
    }
  }
  const rise = one(heights);
  if (
    !rise ||
    !widths.length ||
    !sectionDepths.length ||
    !evidence.some((e) =>
      drawings.some((d) => d.kind === "elevation" && d.page.page === e.page),
    )
  )
    return candidates;
  const openings = roofOpenings(model, roof);
  for (const { page: floor, kind, sheet } of drawings) {
    if (kind !== "floor-plan") continue;
    const align = alignPlans(floor, plan);
    if (!align) continue;
    for (const fireplace of floor.roofProfile?.fireplaces ?? []) {
      const point = mid(fireplace, floor),
        target = align(point);
      const sizes = (floor.drawingGeometry?.marks ?? []).filter(
        (m) =>
          m.axis === 0 &&
          widths.includes(m.inches) &&
          distance(mid(m.region, floor), point) < 55,
      );
      const dims = plan.drawingGeometry!.marks.filter(
        (m) =>
          m.axis === 0 &&
          sizes.some((f) => f.inches === m.inches) &&
          distance(target, mid(m.region, plan)) < 60,
      );
      if (dims.length !== 1) continue;
      const mark = dims[0],
        width = mark.inches * inch;
      const [x, y] = mid(mark.region, plan);
      const lines = plan.drawingGeometry!.runs;
      const span = lines.find(
        ([k, t, a, b, w]) =>
          k === 0 &&
          w < 0.5 &&
          Math.abs(t - y) < 10 &&
          Math.abs((a + b) / 2 - x) < 2 &&
          Math.abs((b - a) * scale - width) < width * 0.06,
      );
      if (!span) continue;
      const [, , left, right] = span;
      const side = lines.find(
        ([k, t, a, b, w]) =>
          k === 1 &&
          w > 0.55 &&
          Math.abs(t - left) < 1 &&
          a < target[1] &&
          b > target[1] &&
          Math.abs((a + b) / 2 - target[1]) < 6,
      );
      if (!side || Math.abs(target[0] - x) > 8) continue;
      const [, , top, bottom] = side;
      if (
        !lines.some(
          ([k, t, a, b, w]) =>
            k === 1 &&
            w > 0.55 &&
            Math.abs(t - right) < 1 &&
            Math.min(b, bottom) - Math.max(a, top) > (bottom - top) * 0.75,
        )
      )
        continue;
      const depth = (width * (bottom - top)) / (right - left);
      if (
        sectionDepths.some((d) => Math.abs(d * inch - depth) > inch) ||
        depth > 10000 ||
        width > 20000
      )
        continue;
      const center = reg.unproject([(left + right) / 2, (top + bottom) / 2]);
      // A touching, tagged skylight provides a local tie more precise than the full-page box.
      const adjacent = openings.filter(
        (o) =>
          o.skylight &&
          Math.abs(o.center[0] - center[0]) < 300 &&
          plan.skylightTags?.some(
            (t) =>
              o.tags.includes(t.text) &&
              distance(mid(t.region, plan), [x, bottom]) < 25,
          ),
      );
      if (adjacent.length === 1) {
        const hole = adjacent[0],
          north = Math.min(...(hole.frame ?? hole.ring).map((pt) => pt[1]));
        if (Math.abs(north - center[1] - depth / 2) < scale * 45) {
          center[0] = hole.center[0];
          center[1] = north - depth / 2 - 1;
        }
      }
      const corners = [-1, 1].flatMap((dx) =>
        [-1, 1].map((dz) => [
          center[0] + (dx * width) / 2,
          center[1] + (dz * depth) / 2,
        ]),
      );
      if (
        !corners.every((c) => insideRing(c, roof.vertices.map(xy))) ||
        openings.some(({ ring, frame }) => {
          const h = frame ?? ring;
          const xs = h.map((v) => v[0]),
            zs = h.map((v) => v[1]);
          return (
            Math.max(...xs) > center[0] - width / 2 &&
            Math.min(...xs) < center[0] + width / 2 &&
            Math.max(...zs) > center[1] - depth / 2 &&
            Math.min(...zs) < center[1] + depth / 2
          );
        })
      )
        continue;
      candidates.push({
        kind: "chimney",
        location: { roofId: roof.id, center },
        solid: {
          type: "chimney",
          width,
          depth,
          rise: rise * inch,
          referenceOffset: offset * inch,
          angle: 0,
        },
        evidence: [
          {
            ...source,
            region: region(plan, [left, y], [right, bottom]),
            note: "Dimensioned roof footprint",
          },
          {
            planId: source.planId,
            page: floor.page,
            sheet,
            region: region(
              floor,
              point,
              mid(sizes.find((s) => s.inches === mark.inches)!.region, floor),
              28,
            ),
            note: "Fireplace and plan width",
          },
          ...evidence.slice(0, 48),
        ],
      });
    }
  }
  return candidates;
}

function parapets(
  model: BuildingModel,
  roof: Roof,
  source: Ref,
  plan: PageEvidence,
  reg: Registration,
  note: RoofFeature,
  membrane: number,
  offset: number,
  scale: number,
) {
  const output: RoofFeature[] = [];
  const spots = plan.roofProfile!.spots;
  const strokes = plan.drawingGeometry!.runs.filter((run) => run[4] > 0.55);
  const courts = roofOpenings(model, roof).flatMap((o, i) =>
    o.overVoid ? [i + 1] : [],
  );
  for (const ring of [0, ...courts]) {
    const points = (ring ? roof.voids![ring - 1] : roof.vertices).map(xy);
    const segments = points.map((a, i) => {
      const b = points[(i + 1) % points.length],
        u = reg.project(a),
        v = reg.project(b);
      const axis = Math.abs(u[0] - v[0]) > Math.abs(u[1] - v[1]) ? 0 : 1,
        cross = 1 - axis;
      const at = u[cross],
        lo = Math.min(u[axis], v[axis]),
        hi = Math.max(u[axis], v[axis]);
      if (Math.abs(at - v[cross]) > 1) return;
      const lines = strokes.filter(
        ([k, t, start, end]) =>
          k === axis &&
          Math.abs(t - at) < 24 &&
          Math.min(hi, end) - Math.max(lo, start) > (hi - lo) * 0.42,
      );
      // Dense hatching is ambiguous and makes pair matching quadratic.
      if (lines.length > 80) return;
      const pair = lines
        .flatMap((l) =>
          lines
            .filter((r) => {
              const width = (r[1] - l[1]) * scale;
              return (
                width >= 70 &&
                width <= 320 &&
                Math.min(hi, l[3], r[3]) - Math.max(lo, l[2], r[2]) >
                  (hi - lo) * 0.4
              );
            })
            .map((r) => [l[1], r[1]]),
        )
        .sort(
          ([s, t], [x, y]) =>
            Math.abs((s + t) / 2 - at) - Math.abs((x + y) / 2 - at),
        )[0];
      if (!pair) return;
      const nearby = spots.filter(
        (s) =>
          s.anchor &&
          s.inches > membrane &&
          s.inches <= membrane + offset &&
          s.anchor[axis] >= lo - 20 &&
          s.anchor[axis] <= hi + 20 &&
          pair.some((t) => Math.abs(t - s.anchor![cross]) < 1.5),
      );
      const elevation = one(nearby.map((s) => s.inches));

      return {
        thickness: Math.round((pair[1] - pair[0]) * scale),
        spot: elevation ? nearby[0] : undefined,
        conflicting: elevation ? [] : nearby,
      };
    });
    // Keep small returns between evidenced runs. Never bridge longer missing runs.
    for (const [edge, a] of points.entries()) {
      const b = points[(edge + 1) % points.length],
        seg = segments[edge];
      const before = segments[(edge + points.length - 1) % points.length],
        after = segments[(edge + 1) % points.length];
      const thickness =
        seg?.thickness ??
        (before && after && distance(a, b) < 500
          ? Math.min(before.thickness, after.thickness)
          : 0);
      if (!thickness || distance(a, b) < thickness * 2) continue;
      const spot = seg?.spot;
      const height = inch * (spot ? spot.inches - membrane : note.inches!);
      const evidence = [
        {
          ...source,
          region: region(plan, reg.project(a), reg.project(b), 24),
          note: seg
            ? "Paired roof edge lines"
            : "Short return between matched edges",
        },
      ];
      if (spot)
        evidence.push({
          ...source,
          region: spot.region,
          note: "Edge spot elevation",
        });
      for (const ref of seg?.conflicting.slice(0, 8) ?? []) {
        evidence.push({
          ...source,
          region: ref.region,
          note:
            "Check differing edge elevation · " +
            (ref.inches - membrane) +
            "″ above roof",
        });
      }
      output.push({
        kind: "parapet",
        location: { roofId: roof.id, center: a.map((n, j) => (n + b[j]) / 2) },
        solid: {
          type: "parapet",
          edge,
          ring,
          thickness,
          height,
          basis: spot
            ? "spot"
            : seg?.conflicting.length
              ? "conflict"
              : seg
                ? "section"
                : "return",
        },
        evidence: [
          ...evidence,
          ...note.evidence
            .slice(0, 8)
            .map((e) => ({ ...e, note: "Parapet height reference" })),
        ],
      });
    }
  }
  return output;
}

// A nominal membrane is distinct from the architectural top-of-roof datum.
// Without a common base and corroborating views, retain the original notes.
export function reconstructRoof(
  model: BuildingModel,
  planId: string,
  drawings: Drawing[],
  features: RoofFeature[],
) {
  const sections = drawings.filter((d) => d.kind === "section"),
    elevations = drawings.filter((d) => d.kind === "elevation");
  const top = datum(sections, "ROOF"),
    base = datum(sections, "FIRST FLOOR");
  if (
    top === undefined ||
    base === undefined ||
    top !== datum(elevations, "ROOF") ||
    base !== datum(elevations, "FIRST FLOOR")
  )
    return;
  const notes = features.filter(
    (f) => f.evidence[0].planId === planId && !f.location,
  );
  const chimney = notes.find((f) => f.kind === "chimney");
  const walls = notes.filter(
    (f) =>
      f.kind === "parapet" &&
      f.inches &&
      f.evidence.some((e) => sections.some((s) => s.page.page === e.page)),
  );
  const proposals = new Map<RoofFeature, RoofFeature[]>();
  for (const roof of model.roofs) {
    if (
      roof.surface === "roof-deck" ||
      roof.vertices.some((v) => Math.abs(v[1] - roof.vertices[0][1]) > 1)
    )
      continue;
    const sources = roof.evidence.flatMap((source) => {
      const plan = drawings.find(
        (d) => d.kind === "roof-plan" && d.page.page === source.page,
      )?.page;
      if (!plan?.roofProfile || source.planId !== planId || !source.region)
        return [];
      const reg = roofRegistration(roof, plan, source.region);
      return reg ? [{ reg, plan, source }] : [];
    });
    if (sources.length !== 1) continue;
    const [{ reg, plan, source }] = sources,
      spots = plan.roofProfile!.spots;
    const membrane = base + Math.round(roof.vertices[0][1] / inch),
      offset = top - membrane;
    if (
      offset <= 0 ||
      offset > 96 ||
      spots.filter((s) => s.inches === membrane).length < 2 ||
      !spots.some((s) => s.inches === top)
    )
      continue;
    const scale = distance(reg.unproject([1, 0]), reg.unproject([0, 0]));
    if (chimney) {
      const hits = chimneys(
        model,
        roof,
        source,
        plan,
        reg,
        drawings,
        chimney,
        offset,
        scale,
      );
      if (hits.length)
        proposals.set(chimney, [...(proposals.get(chimney) ?? []), ...hits]);
    }
    if (
      walls.length === 1 &&
      spots.some((s) => s.inches - membrane === walls[0].inches)
    ) {
      if (walls[0].inches! > offset) continue;
      const hits = parapets(
        model,
        roof,
        source,
        plan,
        reg,
        walls[0],
        membrane,
        offset,
        scale,
      );
      if (hits.length)
        proposals.set(walls[0], [...(proposals.get(walls[0]) ?? []), ...hits]);
    }
  }
  for (const [note, hits] of proposals) {
    if (note.kind === "chimney" && hits.length !== 1) continue;
    if (features.length - 1 + hits.length <= 500)
      features.splice(features.indexOf(note), 1, ...hits);
  }
}
