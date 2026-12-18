import { hasEstimatedHeight } from "./room-measurements";
import type { BuildingModel } from "./model";
import { reviewRoomHeights } from "./truss-height-review";
import { memberLength, modelTrusses, type Zone } from "./trusses";

export const roomName = (label: string) =>
  label
    .replace(
      /\s*[—–;]\s*(unconfirmed|height unresolved|height required|needs review).*$/i,
      "",
    )
    .trim();
export function individualHeightNeeded(z: Zone, model?: BuildingModel) {
  if (
    hasEstimatedHeight(z, model) ||
    z.coverageBand === "remainder" ||
    z.partialEnd
  )
    return true;
  if (
    z.heightUnresolved &&
    model?.roomMeasurements?.some(
      (r) =>
        r.levelId === z.levelId &&
        r.roomId === z.roomId &&
        r.ceilingType !== "flat",
    )
  )
    return true;
  return (
    !!z.heightUnresolved &&
    /unverified compartment height|lower line between wall faces|unverified local soffit|garage|mechanical|step[- ]down|vault|pitched|dropped ceiling|sloped ceiling|conflicting.*height|height.*conflict/i.test(
      [z.label, ...z.evidence.map((e) => e.note)].join(" "),
    )
  );
}
export function feetInches(mm: number) {
  const inches = Math.round((mm / 25.4) * 8) / 8;
  return `${Math.floor(inches / 12)}′ ${+(inches % 12).toFixed(3)}″`;
}
export type RoomPreview = {
  id: string;
  name: string;
  status: "ready" | "height-needed" | "geometry-needed";
  heightMm: number | null;
  origin: "estimated" | "detected" | "entered" | "suggested" | "missing";
  message: string;
};
/** Use the same height and origin on the room card and in the preview. */
export function roomHeight(
  model: BuildingModel,
  zone: Zone,
  suggestion: number | null,
  override?: number,
  basis?: "floor-model" | "reviewer-entered",
): Pick<RoomPreview, "heightMm" | "origin"> {
  const estimated = hasEstimatedHeight(zone, model);
  if (override !== undefined && (zone.heightUnresolved || estimated))
    return { heightMm: override, origin: "entered" };
  if (zone.heightUnresolved) {
    if (individualHeightNeeded(zone, model) || suggestion === null)
      return { heightMm: null, origin: "missing" };
    return {
      heightMm: suggestion,
      origin: basis === "reviewer-entered" ? "entered" : "suggested",
    };
  }
  return {
    heightMm: zone.ceilingHeight,
    origin: estimated
      ? "estimated"
      : zone.heightReview?.basis === "floor-model"
        ? "suggested"
        : zone.heightReview
          ? "entered"
          : "detected",
  };
}

/** Pure preview: no saved edits or approvals are made until the user applies it. */
export function previewRoomTrusses(
  input: BuildingModel,
  options: {
    levelId: string;
    zoneIds: string[];
    suggestedHeightMm: number | null;
    overrides: Record<string, number>;
    note?: string;
    suggestedBasis?: "floor-model" | "reviewer-entered";
  },
) {
  let model = input;
  const rooms: RoomPreview[] = [];
  const pending = (input.trussZones ?? []).filter(
    (z) =>
      z.levelId === options.levelId &&
      !z.confirmed &&
      z.members === undefined &&
      z.kind !== "slab-on-grade" &&
      options.zoneIds.includes(z.id),
  );
  for (const zone of pending) {
    const override = options.overrides[zone.id];
    const { heightMm: height, origin } = roomHeight(
      input,
      zone,
      options.suggestedHeightMm,
      override,
      options.suggestedBasis,
    );
    const row = {
      id: zone.id,
      name: roomName(zone.label),
      heightMm: height,
      origin,
    };
    if (
      height === null ||
      !Number.isFinite(height) ||
      height <= 0 ||
      height > 30000
    ) {
      rooms.push({
        ...row,
        status: "height-needed",
        message: "Enter this room’s ceiling height from its drawing.",
      });
      continue;
    }
    const note =
      options.note?.trim() ||
      (origin === "suggested"
        ? "User accepted the floor-model height suggestion for this room; room-specific ceiling measurement was not established by extraction."
        : "Ceiling height entered by user during truss review.");
    try {
      const result = reviewRoomHeights(model, {
        levelId: options.levelId,
        zoneIds: [zone.id],
        heightMm: height,
        basis: origin === "suggested" ? "floor-model" : "reviewer-entered",
        note,
        generate: true,
        replaceEstimate: override !== undefined,
      });
      // Failed rooms keep their original state. A preview must not silently save
      // a height suggestion to a room the user is not adding to the model.
      if (result.generatedRooms) {
        model = result.model;
        rooms.push({
          ...row,
          status: "ready",
          message: "Fits the modeled walls.",
        });
      } else
        rooms.push({
          ...row,
          status: "geometry-needed",
          message: result.messages[0] ?? "Room boundaries need adjustment.",
        });
    } catch (e) {
      rooms.push({
        ...row,
        status: "geometry-needed",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const addedIds = new Set(
    rooms.filter((r) => r.status === "ready").map((r) => r.id),
  );
  const members = modelTrusses(model).members.filter((m) =>
    addedIds.has(m.zoneId),
  );
  return {
    model,
    rooms,
    ready: addedIds.size,
    trussCount: new Set(members.map((m) => m.trussId)).size,
    memberCount: members.length,
    linearFeet: members.reduce((n, m) => n + memberLength(m), 0) / 304.8,
  };
}

// A reviewer can enter one verified height for matching parts of one
// flat field. Never copy a model suggestion or a neighboring room's value.
export function matchingHeightParts(model: BuildingModel, source: Zone) {
  const eligible = (z: Zone) =>
    z.inferred &&
    !z.confirmed &&
    !z.members &&
    !z.heightReview &&
    z.kind !== "slab-on-grade" &&
    z.coverageBand !== "remainder" &&
    !z.partialEnd &&
    (z.heightUnresolved || hasEstimatedHeight(z, model)) &&
    !/\b(lower line between wall faces|soffit|vault|vaulted|pitched|sloped|step[- ]down|mechanical|garage|dropped|compartment|water closet|wc)\b/i.test(
      [z.label, ...z.evidence.map((e) => e.note)].join(" "),
    );
  const row = model.roomMeasurements?.find(
    (r) => r.levelId === source.levelId && r.roomId === source.roomId,
  );
  if (
    !row ||
    !eligible(source) ||
    !["flat", "unknown"].includes(row.ceilingType)
  )
    return [];
  return (model.trussZones ?? []).filter(
    (z) =>
      z.id !== source.id &&
      z.roomId === source.roomId &&
      z.levelId === source.levelId &&
      z.kind === source.kind &&
      z.upperLevelId === source.upperLevelId &&
      !!z.heightUnresolved === !!source.heightUnresolved &&
      Math.abs(z.ceilingHeight - source.ceilingHeight) <= 1 &&
      eligible(z),
  );
}
