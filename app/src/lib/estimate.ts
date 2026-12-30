import { concreteSlabLevels, isSlabFraming } from "./concrete-slab";
import {
  isUpperFloor,
  manualTruss,
  roofAssemblyDepth,
  surfaceTrusses,
} from "./preview-trusses";
import { modelFindings } from "./model-findings";
import {
  legacyFramingArea,
  modelTrusses,
  memberLength,
  withoutTrussCoverage,
} from "./trusses";
import { wallArea as profiledWallArea } from "./model";
import { length, minimumWallTop, type BuildingModel } from "./model";
import {
  modelWallFraming,
  polygonFraming,
  FRAMING_TEMPLATE_VERSION,
  BOX_HEADER_WEB,
} from "./framing";
import { panelConnections } from "./panel-connections";
import {
  EstimateSettingsSchema,
  MOCK_ESTIMATE_SETTINGS,
  type EstimateSettings,
} from "./estimate-settings";
const FT = 304.8,
  SF = FT * FT;
const round = (v: number) =>
  Math.round((v + Number.EPSILON * Math.max(1, Math.abs(v))) * 100) / 100;
export const dollars = (v: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    v,
  );
type Kind = "stud" | "track" | "header" | "joist" | "brace" | "truss";
export type Quantity = {
  role?: string;
  elementId: string;
  label: string;
  source:
    | "wall preview"
    | "custom wall"
    | "manual member"
    | "floor preview"
    | "roof preview"
    | "truss assembly";
  kind: Kind;
  lengthFt: number;
};
export type EstimateLine = {
  id: string;
  label: string;
  category: "material" | "labor";
  quantity: number;
  billableQuantity: number;
  unit: "LF" | "SF";
  rate: number;
  amount: number;
};
export const ESTIMATE_EXCLUSIONS = [
  "Fictional prices and illustrative framing quantities; not a supplier quote, engineered takeoff, or cost to build the whole project.",
  "No specified steel grade/gauge, stock-length optimization, connectors, fasteners, engineered bracing design, sheathing, foundations, roof covering, doors/windows, finishes, MEP, engineering, permits, or tax.",
  "Opening framing uses modeled dimensions without an invented unit-to-rough-opening allowance. Per the pilot assumption, door/window unit dimensions are used as provisional framing openings with no added manufacturer clearance. Box headers use two schematic 6-inch C webs and two U tracks matching wall depth; steel gauge, flanges, bearing and connection design are unresolved.",
  "Opening products and unplaced schedule rows are excluded. Openings only affect the framing preview around them.",
  "Horizontal bracing and trusses are quantified but unpriced pending Lorenzo’s estimating rules. Their cost is not included in this partial mock estimate.",
  "Only bottom-floor joists, their perimeter and manual joists use the mock joist rate. Upper-floor, roof and manual truss previews are unpriced and require support review. Roof decks are excluded from automatic roof framing. Manual framing members are included except for bottom framing replaced by a concrete slab. Generic boxes are unpriced.",
  "Wall labor uses gross wall area, without subtracting openings. Floor/roof labor uses net modeled area. Standalone manual-member installation is not quantified separately.",
];
export function buildEstimate(
  model: BuildingModel,
  input: EstimateSettings = model.estimate ?? MOCK_ESTIMATE_SETTINGS,
) {
  const settings = EstimateSettingsSchema.parse(input),
    quantities: Quantity[] = [];
  // Pass explicit scope overrides through to truss and coverage calculations.
  model = { ...model, estimate: settings };
  const slabLevels = concreteSlabLevels(model);
  const findings = modelFindings(model);
  // Lorenzo: wall studs, tracks and header C members share one LF price.
  settings.rates.track = settings.rates.stud;
  settings.rates.header = settings.rates.stud;
  const add = (
    elementId: string,
    label: string,
    source: Quantity["source"],
    kind: Kind,
    mm: number,
    role?: string,
  ) => {
    if (!Number.isFinite(mm) || mm <= 0) return;
    if (quantities.length >= 50000)
      throw new Error(
        "This model exceeds the 50,000-member demo-estimate limit. Estimate a smaller model.",
      );
    quantities.push({
      elementId,
      label,
      source,
      kind,
      lengthFt: mm / FT,
      ...(role ? { role } : {}),
    });
  };
  const previewTrusses = {
    floor: 0,
    roof: 0,
    manual: 0,
    memberCount: 0,
    linearFeet: 0,
  };
  const addPreview = (
    parent: { id: string; label: string },
    kind: "floor" | "roof" | "manual",
    members: ReturnType<typeof surfaceTrusses>,
  ) => {
    previewTrusses[kind] += new Set(members.map((m) => m.trussId)).size;
    previewTrusses.memberCount += members.length;
    for (const m of members) {
      const mm = memberLength(m);
      previewTrusses.linearFeet += mm / FT;
      add(
        parent.id,
        parent.label,
        kind === "manual"
          ? "manual member"
          : kind === "floor"
            ? "floor preview"
            : "roof preview",
        "truss",
        mm,
        m.role,
      );
    }
  };
  const customWalls = new Map(
    (model.framingAssemblies ?? []).map((a) => [a.wallId, a]),
  );
  const customMembers = new Set(
    (model.framingAssemblies ?? []).flatMap((a) => a.componentIds),
  );
  const components = new Map(model.components.map((c) => [c.id, c]));
  const panelFrames = modelWallFraming(model, settings.spacingMm);
  const connections = panelConnections(model).connections;
  let wallArea = 0,
    floorArea = 0,
    roofArea = 0;
  for (const wall of model.walls) {
    const assembly = customWalls.get(wall.id);
    if (assembly) {
      if (
        assembly.componentIds.some((id) => {
          const c = components.get(id);
          return c && c.kind !== "box";
        })
      )
        wallArea += profiledWallArea(wall) / SF;
      continue;
    }
    const pieces = panelFrames.get(wall.id) ?? [];
    if (pieces.length) wallArea += profiledWallArea(wall) / SF;
    for (const p of pieces)
      add(
        wall.id,
        wall.label,
        "wall preview",
        p.kind,
        p.kind === "stud" ? p.height : p.width,
        p.role,
      );
  }
  for (const c of model.components) {
    if (
      c.kind === "box" ||
      (!customMembers.has(c.id) && isSlabFraming(c, slabLevels))
    )
      continue;
    if (c.kind === "truss") {
      addPreview(c, "manual", manualTruss(c));
      continue;
    }
    add(
      c.id,
      c.label,
      customMembers.has(c.id) ? "custom wall" : "manual member",
      c.kind,
      c.kind === "stud" ? c.height : c.length,
      c.framingRole,
    );
  }
  if (settings.includeFloorFraming)
    for (const level of model.levels) {
      if (slabLevels.has(level.id)) continue;
      floorArea +=
        legacyFramingArea(
          model,
          level.outline.map((p) => [p[0], level.elevation, p[1]]),
          level.voids.map((h) => h.map((p) => [p[0], level.elevation, p[1]])),
          level.id,
        ) / SF;
      if (isUpperFloor(model, level)) {
        addPreview(
          level,
          "floor",
          surfaceTrusses(model, level, settings.spacingMm),
        );
        continue;
      }
      for (const l of withoutTrussCoverage(
        model,
        polygonFraming(level.outline, level.voids, settings.spacingMm).map(
          (l) => ({
            start: [l.start[0], level.elevation, l.start[1]],
            end: [l.end[0], level.elevation, l.end[1]],
          }),
        ),
      ))
        add(
          level.id,
          level.label,
          "floor preview",
          "joist",
          Math.hypot(...l.end.map((v, i) => v - l.start[i])),
        );
    }
  if (settings.includeRoofFraming)
    for (const roof of model.roofs) {
      if (roof.surface === "roof-deck") continue;
      // Clip the installation area against room zones at the same elevation
      // as the preview spans, including the edges of any openings.
      const depth = roofAssemblyDepth(model, roof);
      const underside = (ring: number[][]) =>
        depth ? ring.map(([x, y, z]) => [x, y - depth, z]) : ring;
      roofArea +=
        legacyFramingArea(
          model,
          underside(roof.vertices),
          (roof.voids ?? []).map(underside),
        ) / SF;
      addPreview(
        roof,
        "roof",
        surfaceTrusses(model, roof, settings.spacingMm, depth),
      );
    }
  const trusses = modelTrusses(model);
  for (const member of trusses.members)
    add(
      member.id,
      member.role,
      "truss assembly",
      "truss",
      memberLength(member),
      member.role,
    );
  const lines: EstimateLine[] = [];
  const names = {
    stud: "Studs",
    track: "Tracks",
    header: "Headers",
    joist: "Joists / perimeter members",
  };
  for (const kind of ["stud", "track", "header", "joist"] as const) {
    const quantity = round(
      quantities
        .filter((q) => q.kind === kind)
        .reduce((sum, q) => sum + q.lengthFt, 0),
    );
    const billableQuantity = round(
      quantity * (1 + settings.wastePercent / 100),
    );
    if (quantity)
      lines.push({
        id: kind,
        label: names[kind],
        category: "material",
        quantity,
        billableQuantity,
        unit: "LF",
        rate: settings.rates[kind],
        amount: round(billableQuantity * settings.rates[kind]),
      });
  }
  if (settings.includeLabor)
    for (const [id, label, area] of [
      ["wallLabor", "Wall framing installation", wallArea],
      ["floorLabor", "Floor framing installation", floorArea],
      ["roofLabor", "Roof framing installation", roofArea],
    ] as const) {
      const quantity = round(area);
      if (quantity)
        lines.push({
          id,
          label,
          category: "labor",
          quantity,
          billableQuantity: quantity,
          unit: "SF",
          rate: settings.rates[id],
          amount: round(quantity * settings.rates[id]),
        });
    }
  const materials = round(
    lines
      .filter((l) => l.category === "material")
      .reduce((s, l) => s + l.amount, 0),
  );
  const labor = round(
    lines
      .filter((l) => l.category === "labor")
      .reduce((s, l) => s + l.amount, 0),
  );
  const delivery = quantities.length ? round(settings.delivery) : 0;
  const direct = round(materials + labor + delivery);
  const contingency = round((direct * settings.contingencyPercent) / 100);
  const markup = round(((direct + contingency) * settings.markupPercent) / 100);
  const total = round(direct + contingency + markup);
  if (
    !Number.isFinite(total) ||
    Math.round(total * 100) > Number.MAX_SAFE_INTEGER
  )
    throw new Error("Estimate exceeds the supported calculation range.");
  const byElement = new Map<string, Quantity[]>();
  for (const q of quantities) {
    const list = byElement.get(q.elementId) ?? [];
    list.push(q);
    byElement.set(q.elementId, list);
  }
  const wallPanels = model.walls.map((wall) => {
    const assembly = customWalls.get(wall.id);
    const ids = new Set(assembly?.componentIds ?? [wall.id]);
    const members = [...ids].flatMap((id) => byElement.get(id) ?? []);
    const sum = (kinds: Kind[]) =>
      round(
        members
          .filter((q) => kinds.includes(q.kind))
          .reduce((s, q) => s + q.lengthFt, 0),
      );
    const openings = model.openings.filter((o) => o.wallId === wall.id);
    return {
      wallId: wall.id,
      label: wall.label,
      source: assembly ? "saved custom members" : FRAMING_TEMPLATE_VERSION,
      studLinearFeet: sum(["stud", "header", "brace"]),
      trackLinearFeet: sum(["track"]),
      horizontalBracingLinearFeet: sum(["brace"]),
      totalLinearFeet: sum(["stud", "header", "track", "brace"]),
      connectionStudLinearFeet: round(
        members
          .filter((q) => q.role === "panel connection stud")
          .reduce((s, q) => s + q.lengthFt, 0),
      ),
      connectionReviewCount: connections.filter(
        (c) =>
          (c.throughWallId === wall.id || c.branchWallId === wall.id) &&
          c.messages.length,
      ).length,
      openingSizesToVerify: openings.filter(
        (o) => !o.dimensionBasis || o.dimensionBasis === "unknown",
      ).length,
      headersToReview: openings.filter(
        (o) =>
          o.sill + o.height + BOX_HEADER_WEB + 38 >
          minimumWallTop(wall, o.offset, o.offset + o.width),
      ).length,
    };
  });
  return {
    wallPanels,
    framingQuantities: {
      version: "lorenzo-2026-11-17" as const,
      bracingLinearFeet: round(
        quantities
          .filter((q) => q.kind === "brace")
          .reduce((s, q) => s + q.lengthFt, 0),
      ),
      previewTrusses: {
        ...previewTrusses,
        linearFeet: round(previewTrusses.linearFeet),
      },
      trussLinearFeet: round(
        trusses.members.reduce((s, m) => s + memberLength(m) / FT, 0),
      ),
      trussCount: new Set(trusses.members.map((m) => m.trussId)).size,
      trussMemberCount: trusses.members.length,
      trussMembers: trusses.members.map((m) => ({
        ...m,
        lengthMm: memberLength(m),
      })),
      warnings: trusses.warnings,
      pricingStatus: "not-priced" as const,
    },
    panelConnections: connections,
    connectionReviewCount: connections.filter((c) => c.messages.length).length,
    framingTemplate: FRAMING_TEMPLATE_VERSION,
    openingSizesToVerify: wallPanels.reduce(
      (s, p) => s + p.openingSizesToVerify,
      0,
    ),
    headersToReview: wallPanels.reduce((s, p) => s + p.headersToReview, 0),
    version: 1 as const,
    label: "MOCK PRICING — PRELIMINARY FRAMING ESTIMATE",
    currency: "USD",
    name: model.name,
    settings,
    lines,
    quantities,
    materials,
    labor,
    delivery,
    direct,
    contingency,
    markup,
    total,
    wallArea: round(wallArea),
    floorArea: round(floorArea),
    roofArea: round(roofArea),
    unpricedBoxes: model.components.filter((c) => c.kind === "box").length,
    unresolvedIssues: findings.actions.length,
    reviewEvidence: findings.actions.reduce((n, g) => n + g.issues.length, 0),
    missingWallOpenings: findings.coverage.missing,
    uncertainScheduleTags: findings.coverage.uncertain.length,
    skylightRows: findings.coverage.roof.length,
    excludedRows:
      findings.coverage.site.length + findings.coverage.enclosure.length,
    missingRoomHeights: findings.missingRoomHeights,
    modelingAssumptions: findings.assumptions.map((g) => ({
      description: g.title,
      affected: g.issues.length,
    })),
    unconfirmedScales: model.calibrations.filter((c) => !c.confirmed).length,
    exclusions: ESTIMATE_EXCLUSIONS,
  };
}
export type Estimate = ReturnType<typeof buildEstimate>;
export function estimateCsv(
  estimate: Estimate,
  revision: string | null,
  unsaved: boolean,
): string {
  const rows: unknown[][] = [
    [estimate.label],
    ["Project", estimate.name],
    ["Revision", revision ?? "No saved revision"],
    ["Unsaved changes", unsaved ? "Yes" : "No"],
    ["Currency", "USD"],
    [],
    [
      "Item",
      "Quantity",
      "Unit",
      "Quantity incl. waste",
      "Mock unit rate USD",
      "Amount USD",
    ],
  ];
  for (const l of estimate.lines)
    rows.push([
      l.label,
      l.quantity,
      l.unit,
      l.billableQuantity,
      l.rate,
      l.amount,
    ]);
  rows.push(
    [],
    ["Quantity only - pricing pending", "Linear feet"],
    ["Horizontal bracing", estimate.framingQuantities.bracingLinearFeet],
    [
      "Truss chords, diagonals and verticals",
      estimate.framingQuantities.trussLinearFeet,
    ],
    ["Room trusses", estimate.framingQuantities.trussCount],
    [
      "Upper floor truss previews",
      estimate.framingQuantities.previewTrusses.floor,
    ],
    ["Roof truss previews", estimate.framingQuantities.previewTrusses.roof],
    ["Manual trusses", estimate.framingQuantities.previewTrusses.manual],
    [
      "Preview and manual truss members LF",
      estimate.framingQuantities.previewTrusses.linearFeet,
    ],
    ...estimate.framingQuantities.warnings.map((w) => ["Truss review", w]),
  );
  rows.push(
    [],
    ["Materials incl. waste", estimate.materials],
    ["Labor", estimate.labor],
    ["Delivery", estimate.delivery],
    ["Direct subtotal", estimate.direct],
    [
      `Contingency (${estimate.settings.contingencyPercent}%) on direct subtotal`,
      estimate.contingency,
    ],
    [
      `Markup (${estimate.settings.markupPercent}%) on subtotal + contingency`,
      estimate.markup,
    ],
    ["MOCK TOTAL — tax excluded", estimate.total],
    [],
    ["Waste percent (materials only)", estimate.settings.wastePercent],
    ["Spacing mm", estimate.settings.spacingMm],
    ["Concrete slab on lowest floor", estimate.settings.concreteSlab],
    ["Automatic floor framing enabled", estimate.settings.includeFloorFraming],
    ["Roof framing included", estimate.settings.includeRoofFraming],
    ["Unpriced generic boxes", estimate.unpricedBoxes],
    ["Review tasks", estimate.unresolvedIssues],
    ["Supporting checks and notes", estimate.reviewEvidence],
    ["Missing scheduled wall placements", estimate.missingWallOpenings],
    [
      "Schedule tags with ambiguous scope or quantity",
      estimate.uncertainScheduleTags,
    ],
    [
      "Roof skylight rows requiring separate coordination",
      estimate.skylightRows,
    ],
    ["Excluded gate and shower enclosure rows", estimate.excludedRows],
    ["Unknown room heights", estimate.missingRoomHeights],
    ...estimate.modelingAssumptions.map((a) => [
      "Modeling assumption",
      a.description,
      a.affected,
    ]),
    ["Unconfirmed scales", estimate.unconfirmedScales],
    [],
    ["Assumptions and exclusions"],
  );
  for (const text of estimate.exclusions) rows.push([text]);
  rows.push(
    [],
    ["Wall panel linear feet — before waste"],
    [
      "Wall",
      "C members incl. header and HB LF",
      "Tracks LF",
      "Total LF",
      "Opening sizes to verify",
      "Header fit checks",
      "Template/source",
      "Connection stud LF (included in stud total)",
      "Connection review checks",
      "Horizontal bracing LF (included in C member total; unpriced)",
    ],
  );
  for (const p of estimate.wallPanels)
    rows.push([
      p.label,
      p.studLinearFeet,
      p.trackLinearFeet,
      p.totalLinearFeet,
      p.openingSizesToVerify,
      p.headersToReview,
      p.source,
      p.connectionStudLinearFeet,
      p.connectionReviewCount,
      p.horizontalBracingLinearFeet,
    ]);
  rows.push(
    [],
    ["Quantity detail — illustrative geometry, not stock orders"],
    ["Element ID", "Label", "Source", "Kind", "Length LF", "Role"],
  );
  for (const q of estimate.quantities)
    rows.push([
      q.elementId,
      q.label,
      q.source,
      q.kind,
      round(q.lengthFt),
      q.role ?? "",
    ]);
  return rows
    .map((row) =>
      row
        .map((value) => {
          let text = String(value);
          if (typeof value === "string" && /^[\s]*[=+@-]/.test(text))
            text = "'" + text;
          return '"' + text.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
