import type { PageEvidence } from "./worker";

// A section dimension is a local scale, never an instruction to apply
// its value to the whole floor. Only compare within the same cut.
export function sectionClearance(
  page: PageEvidence,
  region: number[],
  proposed: number | null,
) {
  const g = page.drawingGeometry;
  if (!g || g.runs.length > 12000 || g.marks.length > 1500) return;
  const { width: w, height: h } = page;
  const [left, top, right, bottom] = region.map((n, i) => n * (i % 2 ? h : w));
  const x = (left + right) / 2;
  const marks = g.marks.filter(
    (m) =>
      m.axis === 1 &&
      m.inches >= 72 &&
      Math.abs(((m.region[1] + m.region[3]) * h) / 2 - (top + bottom) / 2) <
        (bottom - top) * 0.35,
  );
  if (!marks.length || marks.length > 24) return;
  // Require an aligned vertical witness line and a unique local scale.
  const scales = marks.flatMap((m) => {
    const [a, b, c, d] = m.region;
    return g.runs
      .filter(
        ([k, at, u, v, pen]) =>
          k === 1 &&
          pen <= 0.5 &&
          Math.abs(at - ((a + c) * w) / 2) < 14 &&
          Math.abs(u + v - (b + d) * h) < 18 &&
          u <= top + (bottom - top) * 0.25 &&
          v >= bottom - (bottom - top) * 0.25 &&
          v - u > 40,
      )
      .map(([, , u, v]) => (25.4 * m.inches) / (v - u));
  });
  if (!scales.length || Math.max(...scales) > 1.01 * Math.min(...scales))
    return;
  const unit = scales[0];
  const lines = g.runs.filter(
    ([k, , a, b, p]) =>
      k === 0 && p >= 0.7 && a < x && b > x && b - a >= (right - left) * 0.65,
  );
  if (lines.length > 64) return;
  // Even a fine line can indicate a lower soffit. It is ambiguous if
  // it terminates at two vertical room faces below the main underside.
  // Require both faces, so text boxes and partial leaders do not qualify.
  const walls = g.runs.filter(
    ([k, at, , , pen]) =>
      k === 1 &&
      pen >= 0.7 &&
      at >= left - (right - left) * 0.25 &&
      at <= right + (right - left) * 0.25,
  );
  const drops = g.runs.filter(
    ([k, y, a, b, pen]) =>
      k === 0 &&
      pen < 0.7 &&
      a < x &&
      x < b &&
      b - a >= (right - left) * 0.4 &&
      y > top &&
      y < top + (bottom - top) * 0.32,
  );
  if (walls.length > 128 || drops.length > 64) return;
  for (const [, y, a, b] of drops) {
    const full = [a, b].every((t) =>
      walls.some(
        ([, at, u, v]) =>
          Math.abs(at - t) < 0.25 &&
          u < y - 2 &&
          Math.abs(v - bottom) < 0.15 * (bottom - top) &&
          lines.some(([, l]) => Math.abs(l - u) < 0.25) &&
          lines.some(([, l]) => Math.abs(l - v) < 0.25),
      ),
    );
    if (!full) continue;
    const base = walls.find(
      ([, at, u, v]) =>
        Math.abs(at - a) < 0.25 &&
        u < y - 2 &&
        Math.abs(v - bottom) < 0.15 * (bottom - top),
    )!;
    const candidate = (base[3] - y) * unit;
    if (candidate > 0 && (proposed === null || candidate <= proposed + 25.4))
      return {
        mm: Math.round(candidate),
        ambiguous: true,
        note:
          "A lower line between wall faces measures about " +
          (candidate / 25.4).toFixed(1) +
          " in above the floor at this cut. Verify the finished ceiling before using either line.",
      };
  }
  if (proposed === null) return;
  const pairs = lines.flatMap(([, a]) =>
    lines
      .filter(
        ([, b]) =>
          b > a &&
          Math.abs(b - bottom) < 0.15 * (bottom - top) &&
          Math.abs(a - top) < 0.15 * (bottom - top) &&
          Math.abs((b - a) * unit - proposed) < 25.4,
      )
      .map(([, b]) => [a, b]),
  );
  if (!pairs.length) return;
  const [ceiling, floor] = pairs[0];
  if (
    pairs.some(
      ([a, b]) =>
        Math.abs(a - ceiling) * unit > 25.4 ||
        Math.abs(b - floor) * unit > 25.4,
    )
  )
    return;
  const clear = (floor - ceiling) * unit;
  return {
    ambiguous: false,
    mm: Math.round(clear),
    note:
      "Section line spacing at the cited cut measures approximately " +
      (clear / 25.4).toFixed(1) +
      " in using a printed vertical dimension. Verify the local floor and underside. This remains a graphical estimate.",
  };
}

// A printed dimension ending on a substantial return inside the proposed
// span is evidence of a step. Never treat the far wall as continuous.
export function interiorReturn(
  lo: number,
  hi: number,
  left: number,
  right: number,
  d: {
    axis: 0 | 1;
    lo: number;
    hi: number;
    at: number;
    mm: number;
    arrows?: boolean;
    chain?: boolean;
  },
  ink: { axis: 0 | 1; lo: number; hi: number; at: number }[],
) {
  if (
    d.arrows ||
    d.chain ||
    d.at <= left ||
    d.at >= right ||
    d.mm < 0.75 * (hi - lo)
  )
    return false;
  const end =
    Math.abs(d.lo - lo) < 152.4 && hi - d.hi > 304.8
      ? d.hi
      : Math.abs(d.hi - hi) < 152.4 && d.lo - lo > 304.8
        ? d.lo
        : undefined;
  if (end === undefined) return false;
  return ink.some(
    (s) =>
      s.axis !== d.axis &&
      Math.abs(s.at - end) < 12.7 &&
      s.lo <= d.at &&
      d.at <= s.hi &&
      Math.min(s.hi, right) - Math.max(s.lo, left) >= 609.6,
  );
}

// Use the room number to locate a cut independently of the model's crop.
// Output is review evidence only. Enclosures and ambiguous lower lines
// cannot establish a flat ceiling or a uniform local floor datum.
export function taggedSection(
  page: PageEvidence,
  roomId: string,
  proposed: number | null,
) {
  const g = page.drawingGeometry;
  const tags = g?.boxedTags?.filter((t) => t.text === roomId);
  if (!g || tags?.length !== 1 || g.runs.length > 12000) return;
  const { x, y } = tags[0];
  const levels = g.runs
    .filter(
      ([axis, , a, b, p]) =>
        axis === 0 && p >= 0.7 && a < x && b > x && b - a >= 50,
    )
    .map((r) => r[1]);
  if (!levels.length || levels.length > 64) return;
  const top = Math.max(...levels.filter((v) => v < y)),
    bottom = Math.min(...levels.filter((v) => v > y));
  if (
    !Number.isFinite(top + bottom) ||
    bottom - top < 40 ||
    Math.abs(y - (top + bottom) / 2) > (bottom - top) * 0.3
  )
    return;
  const radius = Math.min(x, page.width - x, (bottom - top) * 0.5);
  if (radius <= 0) return;
  const region = [
    (x - radius) / page.width,
    top / page.height,
    (x + radius) / page.width,
    bottom / page.height,
  ];
  const check = sectionClearance(page, region, proposed);
  if (!check) return;
  return { ...check, region, note: "Boxed room " + roomId + ". " + check.note };
}
