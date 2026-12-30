import type { BuildingModel } from "./model";
import { MEMBER_FACE } from "./framing-constants";
import { scheduleScope } from "./schedule-coverage";
import { edgeDistance } from "./polygon-distance";
import { insideRing } from "./trusses";

type Roof = BuildingModel["roofs"][number];
type Point = number[];
const plan = ([x, , z]: Point) => [x, z];
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Rectangular in plan, including after rotating the parent roof.
function rectangle(ring: Point[]) {
  if (ring.length !== 4) return;
  const [a, b, c, d] = ring;
  const width = distance(a, b),
    depth = distance(a, d);
  if (
    Math.min(width, depth) < 1 ||
    Math.hypot(a[0] + c[0] - b[0] - d[0], a[1] + c[1] - b[1] - d[1]) > 0.01 ||
    Math.abs(distance(a, c) - distance(b, d)) > 0.01
  )
    return;
  return { width, depth };
}

// Keep the schematic perimeter on the roof side of the clear opening.
// Allow for both mitered corners when two openings are close together.
function frameOutline(ring: Point[], boundaries: Point[][]) {
  let gap = Infinity;
  for (const boundary of boundaries) {
    for (const p of ring) gap = Math.min(gap, edgeDistance(p, boundary));
    for (const p of boundary) gap = Math.min(gap, edgeDistance(p, ring));
  }
  const face = Math.min(MEMBER_FACE, gap / (2 * Math.SQRT2));
  if (face < 1) return;
  return ring.map((a, i) => {
    const b = ring[(i + 1) % 4],
      d = ring[(i + 3) % 4];
    return a.map(
      (v, k) =>
        v + face * ((v - b[k]) / distance(a, b) + (v - d[k]) / distance(a, d)),
    );
  });
}

// Use schedule size as a fallback. Array order never determines a tag.
export function roofOpenings(model: BuildingModel, roof: Roof) {
  if (roof.surface === "roof-deck" || !roof.voids?.length) return [];
  // Fixed and operable describe motion. In that case the label identifies the host.
  const rows = (model.scheduleEntries ?? []).filter(
    (row) =>
      scheduleScope(
        /^(fixed|operable)$/i.test(row.operation.trim())
          ? { ...row, operation: "" }
          : row,
      ) === "roof",
  );
  const floorHoles =
    model.levels.find((l) => l.id === roof.levelId)?.voids ?? [];
  const holes = roof.voids.map((h) => h.map(plan));
  const outline = roof.vertices.map(plan);
  let serial = 0;
  return holes.map((ring, index) => {
    const size = rectangle(ring);
    const overVoid = floorHoles.some((h) =>
      ring.every((p) => insideRing(p, h)),
    );
    // Allow 1/8 inch for the traced dimensions in the drawing.
    const fits = (a: number, b: number) => Math.abs(a - b) <= 25.4 / 8;
    const matches =
      size && !overVoid
        ? rows.filter(
            ({ width, height }) =>
              width &&
              height &&
              ((fits(size.width, width) && fits(size.depth, height)) ||
                (fits(size.depth, width) && fits(size.width, height))),
          )
        : [];
    const tags = [...new Set(matches.map((row) => row.tag).filter(Boolean))];
    const center = ring[0].map((v, k) => (v + ring[2][k]) / 2);
    const match = roof.skylightMatches?.find(
      (m) =>
        distance(m.center, center) < 0.01 &&
        matches.some(
          (row) =>
            row.tag === m.tag &&
            row.tagRole === "instance" &&
            row.evidence.some((e) => e.planId === m.evidence.planId),
        ) &&
        roof.evidence.some(
          (e) => e.page === m.evidence.page && e.planId === m.evidence.planId,
        ),
    );
    const skylight = matches.length > 0;
    const frame = skylight
      ? frameOutline(ring, [
          outline,
          ...holes.filter((other) => other !== ring),
        ])
      : undefined;
    const operation = matches.find((row) => row.tag === match?.tag)?.operation;
    const description =
      operation && /^(fixed|operable)$/i.test(operation)
        ? operation.toLowerCase() + " skylight"
        : "skylight";
    if (skylight) serial++;
    const label = match
      ? match.tag + " · " + description
      : skylight
        ? "Skylight " + serial
        : "Roof opening " + (index + 1);
    return {
      id: roof.id + ":void:" + index,
      roof,
      ring,
      center,
      match,
      size,
      frame,
      skylight,
      tags,
      label,
      overVoid,
    };
  });
}
