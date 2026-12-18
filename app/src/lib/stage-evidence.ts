import type { BuildingModel } from "./model";
import type { ShellDraftData } from "./shell";
import type { Manifest, PageEvidence } from "./worker";

export type DetailStage = "details" | "openings" | "rooms";
/** Unknown classifications/references fail open to broader evidence. Selection
 * changes AI inputs only; compilation still has the complete coordinate frames. */
export function selectStageEvidence(
  pages: PageEvidence[],
  draft: ShellDraftData,
  base: BuildingModel,
  stage: DetailStage,
  manifest?: Manifest,
) {
  const required = new Set(draft.levels.map((l) => l.planPage));
  const kinds =
    stage === "details"
      ? ["floor-plan", "section", "elevation", "roof-plan"]
      : stage === "openings"
        ? ["floor-plan", "section", "elevation", "schedule"]
        : ["floor-plan", "ceiling-plan", "section", "elevation"];
  for (const page of pages) {
    const indexed = manifest?.sheets.find((s) => s.page === page.page);
    const roles: string[] = draft.sheets
      .filter((s) => s.page === page.page)
      .map((s) => s.kind);
    if (indexed?.kind === "ceiling-plan") roles.push(indexed.kind);
    if (!roles.length || roles.includes("other")) return pages;
    if (roles.some((kind) => kinds.includes(kind))) required.add(page.page);
  }
  // Keep citations supporting current dimensions, geometry and unresolved work.
  const sources = [
    ...base.levels,
    ...base.walls,
    ...base.openings,
    ...(stage === "details" ? base.roofs : []),
    ...(base.scheduleEntries ?? []),
    ...(base.unresolvedObservations ?? []),
    ...(base.trussZones ?? []),
    ...(base.roomMeasurements ?? []).flatMap((r) => [
      r,
      { evidence: r.heightEvidence },
      ...r.parts,
    ]),
  ];
  for (const source of sources)
    for (const e of source.evidence) required.add(e.page);
  // Explicit drawing cross-references in retained text may add dependencies.
  for (let pass = 0; pass < pages.length; pass++) {
    const before = required.size;
    for (const p of pages.filter((p) => required.has(p.page))) {
      for (const match of p.text.matchAll(
        /(?:see|refer to|reference)\s+(?:sheet\s+)?([A-Z]{1,3}\d[\w.-]*)/gi,
      )) {
        const target = draft.sheets.find(
          (s) => s.sheet.toUpperCase() === match[1].toUpperCase(),
        );
        if (!target || !pages.some((p) => p.page === target.page)) return pages;
        required.add(target.page);
      }
    }
    if (before === required.size) break;
  }
  if ([...required].some((p) => !pages.some((page) => page.page === p)))
    return pages;
  const selected = pages.filter((p) => required.has(p.page));
  return selected.length >= 2 ? selected : pages;
}
