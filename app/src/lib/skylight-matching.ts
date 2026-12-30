import type { BuildingModel } from "./model";
import { roofOpenings } from "./roof-openings";
import { pageEvidence, type PageEvidence, type Manifest } from "./worker";
import { sheetKind, MAX_SHELL_PAGES } from "./sheet-selection";

type Roof = BuildingModel["roofs"][number];
type Match = NonNullable<Roof["skylightMatches"]>[number];
const normalize = (tag: string) => tag.trim().toUpperCase();

// The evidence box locates the roof on the displayed sheet, not the entire
// page. Reject distorted registrations and verify against actual PDF strokes
// on opposite sides of the footprint in both directions.
export function roofRegistration(
  roof: Roof,
  page: PageEvidence,
  region: number[],
) {
  const { width, height, drawingGeometry } = page;
  if (!drawingGeometry?.runs.length || roof.vertices.length < 3) return;
  const axes = [0, 1].map((i) => {
    const values = roof.vertices.map((p) => p[i * 2]);
    const min = Math.min(...values),
      span = Math.max(...values) - min;
    const length = (region[i + 2] - region[i]) * (i ? height : width);
    return {
      min,
      length,
      scale: length / span,
      start: region[i] * (i ? height : width),
    };
  });
  if (
    axes.some(
      (a) => !Number.isFinite(a.scale) || a.scale <= 0 || a.length < 40,
    ) ||
    Math.abs(axes[0].scale / axes[1].scale - 1) > 0.05
  )
    return;
  const project = (point: number[]) =>
    axes.map(({ start, min, scale }, i) => start + (point[i] - min) * scale);
  const outline = roof.vertices.map(([x, , z]) => project([x, z]));
  const sides = new Set<number>();
  let total = 0,
    supported = 0;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length];
    const axis = Math.abs(a[0] - b[0]) > Math.abs(a[1] - b[1]) ? 0 : 1;
    const cross = 1 - axis,
      lo = Math.min(a[axis], b[axis]),
      hi = Math.max(a[axis], b[axis]);
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (hi - lo < 15 || Math.abs(a[cross] - b[cross]) > 1) continue;
    const { start, length } = axes[cross];
    const fraction = (a[cross] - start) / length;
    if (
      drawingGeometry.runs.some(
        ([k, at, u, v]) =>
          k === axis &&
          Math.abs(at - a[cross]) <= Math.min(20, length * 0.015) &&
          Math.min(hi, v) - Math.max(lo, u) >= (hi - lo) * 0.6,
      )
    ) {
      supported += hi - lo;
      if (fraction < 0.25 || fraction > 0.75)
        sides.add(2 * axis + Number(fraction > 0.5));
    }
  }
  if (sides.size === 4 && supported > total * 0.6)
    return {
      project,
      unproject: (point: number[]) =>
        axes.map(
          ({ start, min, scale }, i) => min + (point[i] - start) / scale,
        ),
    };
}

export function matchSkylights(
  model: BuildingModel,
  planId: string,
  roofPages: PageEvidence[],
) {
  const proposed: { roof: Roof; match: Match }[] = [];
  const rows = model.scheduleEntries ?? [];
  for (const roof of model.roofs) {
    const openings = roofOpenings(model, roof).filter((o) => o.skylight);
    if (!openings.length) continue;
    for (const page of roofPages) {
      if (
        !page.skylightTags?.length ||
        page.skylightTags.length > 500 ||
        page.skylightTags.some(
          ({ region }) =>
            region.length !== 4 ||
            region.some((c) => !(c >= 0 && c <= 1)) ||
            region[0] >= region[2] ||
            region[1] >= region[3],
        ) ||
        page.coordinateSpace !== "displayed-crop-points" ||
        page.rotation !== 0
      )
        continue;
      const sources = roof.evidence.filter(
        (e) => e.planId === planId && e.page === page.page && e.region,
      );
      // A spot elevation or detail on the same page is not another roof.
      const registered = sources.flatMap((source) => {
        const registration = roofRegistration(roof, page, source.region!);
        return registration ? [{ ...registration, source }] : [];
      });
      if (registered.length !== 1) continue;
      const [{ project, source }] = registered;
      const centers = openings.map((o) => project(o.center));
      const labels = page.skylightTags.map(
        ({ text, region: [x, y, u, v] }) => ({
          tag: normalize(text),
          point: [((x + u) * page.width) / 2, ((y + v) * page.height) / 2],
        }),
      );
      const distances = centers.map(([x, y]) =>
        labels.map(({ point: [a, b] }) => Math.hypot(a - x, b - y)),
      );
      for (const [i, opening] of openings.entries()) {
        const j = distances[i].indexOf(Math.min(...distances[i]));
        const { tag } = labels[j];
        const distance = distances[i][j];
        // Require reciprocal, well-separated nearest neighbors. Never force
        // assignment of a missing label to the last remaining equal-size hole.
        const ambiguous = (d: number) =>
          d <= Math.max(distance + 8, distance * 1.6);
        if (
          distance > 36 ||
          distances[i].some((d, k) => k !== j && ambiguous(d)) ||
          distances.some((ds, k) => k !== i && ambiguous(ds[j])) ||
          labels.filter((l) => l.tag === tag).length !== 1
        )
          continue;
        const candidates = rows.filter(
          (row) => normalize(row.tag) === tag && row.kind === "window",
        );
        const row = candidates[0];
        if (
          candidates.length !== 1 ||
          row.tagRole !== "instance" ||
          !opening.tags.includes(row.tag) ||
          !row.evidence.some((e) => e.planId === planId)
        )
          continue;
        proposed.push({
          roof,
          match: {
            center: opening.center,
            tag: row.tag,
            evidence: {
              ...source,
              region: page.skylightTags[j].region,
              note: "Skylight tag matched by roof plan position and scheduled opening dimensions.",
            },
          },
        });
      }
    }
  }
  return proposed.filter(
    ({ roof, match }) =>
      !proposed.some(
        (other) =>
          other.match !== match &&
          (other.match.tag === match.tag ||
            (other.roof === roof && other.match.center === match.center)),
      ),
  );
}

// Only consume roof sheets from the owning project, never a schedule page
// or an arbitrary plan ID supplied in an imported model.
export async function resolveSkylights(
  model: BuildingModel,
  plans: { id: string; manifest: Manifest | null }[],
  read: typeof pageEvidence = pageEvidence,
) {
  const links: { roofId: string; matches: Match[] }[] = [];
  const pending = model.roofs.filter(
    (r) =>
      !r.skylightMatches?.length &&
      roofOpenings(model, r).some((o) => o.skylight),
  );
  if (!pending.length || !model.scheduleEntries?.length) return links;
  const referenced = pending.flatMap((r) => r.evidence.filter((e) => e.region));
  const sheets = plans.flatMap(({ id, manifest }) =>
    (manifest?.sheets ?? [])
      .filter(
        (s) =>
          s.review?.decision !== "exclude" &&
          referenced.some((e) => e.planId === id && e.page === s.page) &&
          sheetKind(s) === "roof-plan",
      )
      .map((s) => ({ id, page: s.page })),
  );
  if (sheets.length > MAX_SHELL_PAGES) return links;
  const byPlan = new Map<string, PageEvidence[]>();
  for (const { id, page } of sheets) {
    try {
      const evidence = await read(id, page, undefined, "skylights");
      if (evidence.page !== page || !evidence.skylightTags?.length) continue;
      const pages = byPlan.get(id) ?? [];
      pages.push({ ...evidence, images: [], text: "", lines: [] });
      byPlan.set(id, pages);
    } catch {
      // Optional evidence must never block an otherwise usable revision.
      console.warn("Roof tag evidence unavailable for page", page);
    }
  }
  const candidates = Array.from(byPlan, ([id, pages]) =>
    matchSkylights(model, id, pages),
  ).flat();
  for (const roof of pending) {
    const hits = candidates.filter((c) => c.roof === roof);
    if (
      hits.length &&
      new Set(hits.map((h) => h.match.evidence.planId)).size === 1
    )
      links.push({ roofId: roof.id, matches: hits.map((h) => h.match) });
  }
  return links;
}
