import type { BuildingModel } from "./model";
import type { RoofFeature } from "./roof-features";
import { sheetKind, MAX_SHELL_PAGES } from "./sheet-selection";
import { resolveSkylights, roofRegistration } from "./skylight-matching";
import { insideRing } from "./trusses";
import { edgeDistance } from "./polygon-distance";
import {
  pageEvidence,
  type Manifest,
  type PageEvidence,
  type Sheet,
} from "./worker";

type Plan = { id: string; manifest: Manifest | null };
type Roof = BuildingModel["roofs"][number];
const horizontal = ([x, , z]: number[]) => [x, z];

function collect(
  features: RoofFeature[],
  roofs: Roof[],
  planId: string,
  sheet: Sheet,
  page: PageEvidence,
) {
  const marks = page.roofMarks;
  if (
    !marks?.length ||
    marks.length > 500 ||
    page.rotation !== 0 ||
    page.coordinateSpace !== "displayed-crop-points"
  )
    return;
  const plan = sheetKind(sheet) === "roof-plan";
  const registered = plan
    ? roofs.flatMap((roof) => {
        const sources = roof.evidence.filter(
          (e) => e.planId === planId && e.page === page.page && e.region,
        );
        const projections = sources.flatMap((source) => {
          const projection = roofRegistration(roof, page, source.region!);
          return projection
            ? [
                {
                  ...projection,
                  source,
                  roof,
                  outline: roof.vertices.map(horizontal),
                },
              ]
            : [];
        });
        return projections.length === 1 ? projections : [];
      })
    : [];
  // Sort in reading order so the numbering doesn't follow CAD layer order.
  for (const mark of [...marks].sort(
    (a, b) => a.region[1] - b.region[1] || a.region[0] - b.region[0],
  )) {
    const { region, inches } = mark;
    if (
      !["drain", "drain-note", "overhang", "chimney", "parapet"].includes(
        mark.kind,
      ) ||
      region.length !== 4 ||
      !region.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
      region[0] >= region[2] ||
      region[1] >= region[3] ||
      (inches !== undefined &&
        !(Number.isFinite(inches) && inches > 0 && inches <= 12000))
    )
      continue;
    const kind = mark.kind === "drain-note" ? "drain" : mark.kind;
    if (!plan && (kind === "drain" || kind === "overhang")) continue;
    const point = [
      ((region[0] + region[2]) * page.width) / 2,
      ((region[1] + region[3]) * page.height) / 2,
    ];
    // A section note or an exception height never establishes a plan position.
    // For overhangs indicate the callout's vicinity only, never extend the roof.
    const hosts =
      mark.kind === "drain" || kind === "overhang"
        ? registered.flatMap(({ roof, outline, unproject, source }) => {
            const center = unproject(point);
            if (
              roof.voids?.some((hole) =>
                insideRing(center, hole.map(horizontal)),
              )
            )
              return [];
            if (
              kind === "drain"
                ? !insideRing(center, outline)
                : edgeDistance(center, outline) >
                  (inches ? inches * 25.4 + 450 : 1000)
            )
              return [];
            return [{ roofId: roof.id, center, sheet: source.sheet }];
          })
        : [];
    if (mark.kind === "drain" && hosts.length !== 1) continue;
    const host = hosts.length === 1 ? hosts[0] : undefined;
    const evidence = {
      planId,
      page: page.page,
      sheet: host?.sheet || sheet.sheet,
      region,
      note:
        mark.kind === "drain"
          ? "Concentric rings near converging slope lines on a roof plan with drainage notes."
          : kind === "overhang"
            ? "Roof overhang callout. Verify the edges against the floor plan."
            : "Drawing reference only. Verify position and extent before modeling.",
    };
    // Repeated elevation and section labels are evidence, not separate assemblies.
    const existing =
      (kind === "chimney" ||
        kind === "parapet" ||
        mark.kind === "drain-note") &&
      features.find(
        (f) =>
          f.kind === kind &&
          !f.location &&
          f.inches === inches &&
          f.evidence[0].planId === planId,
      );
    if (existing) {
      if (existing.evidence.length < 50) existing.evidence.push(evidence);
    } else if (features.length < 500) {
      features.push({
        kind,
        ...(inches ? { inches } : {}),
        evidence: [evidence],
        ...(host
          ? { location: { roofId: host.roofId, center: host.center } }
          : {}),
      });
    }
  }
}

export async function resolveRoofEvidence(
  model: BuildingModel,
  plans: Plan[],
  read = pageEvidence,
) {
  const features: RoofFeature[] = [];
  const cache = new Map<string, Promise<PageEvidence>>();
  const load = (id: string, page: number) => {
    const key = id + ":" + page;
    if (!cache.has(key))
      cache.set(
        key,
        read(id, page, undefined, "roof").then((p) => ({
          ...p,
          images: [],
          text: "",
          lines: [],
        })),
      );
    return cache.get(key)!;
  };
  const links = await resolveSkylights(model, plans, load);
  if (model.roofFeatures?.length) return { links, features };
  const sheets = plans.flatMap(({ id, manifest }) => {
    const roofs = model.roofs.filter(
      (r) =>
        r.surface !== "roof-deck" && r.evidence.some((e) => e.planId === id),
    );
    if (!roofs.length) return [];
    return (manifest?.sheets ?? [])
      .filter((s) => {
        if (s.review?.decision === "exclude") return false;
        const kind = sheetKind(s);
        return kind === "roof-plan"
          ? roofs.some((r) =>
              r.evidence.some((e) => e.planId === id && e.page === s.page),
            )
          : (kind === "section" || kind === "elevation") &&
              /\b(?:chimney|parapet)\b/i.test(s.text);
      })
      .map((sheet) => ({ id, sheet, roofs }));
  });
  if (sheets.length > MAX_SHELL_PAGES) return { links, features };
  for (const { id, sheet, roofs } of sheets) {
    try {
      const page = await load(id, sheet.page);
      if (page.page === sheet.page) collect(features, roofs, id, sheet, page);
    } catch {
      console.warn("Roof feature evidence unavailable for page", sheet.page);
    }
  }
  return { links, features };
}
