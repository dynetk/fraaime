import {
  ModelSchema,
  TrussZone,
  type BuildingModel,
  type RoomMeasurement,
} from "./model";
import { zoneFitsFloor, zonesOverlap, type Zone } from "./trusses";

export function matchesRoom(r: RoomMeasurement, z: Zone) {
  return r.levelId === z.levelId && r.roomId === z.roomId;
}

/** A source observation can exist without a rectangle. Keep the observation
 * immutable, and make any reviewer-supplied rectangle a separate draft. */
export function reviewUnplacedRoom(
  model: BuildingModel,
  room: RoomMeasurement,
  correction: NonNullable<RoomMeasurement["correction"]>,
  bounds?: Pick<Zone, "center" | "width" | "depth" | "rotation" | "id">,
) {
  const source = model.roomMeasurements?.find(
    (r) => r.levelId === room.levelId && r.roomId === room.roomId,
  );
  const floor = model.levels.find((l) => l.id === room.levelId);
  if (
    !source ||
    !floor ||
    model.trussZones?.some((z) => matchesRoom(source, z))
  )
    throw Error("Review this room from its current outline.");
  if (source.ceilingType === "variable" || source.ceilingType === "open")
    throw Error("Only a flat ceiling can receive a truss layout.");
  if (
    !correction.note.trim() ||
    !(correction.heightMm > 0 && correction.heightMm <= 30000)
  )
    throw Error("Enter the flat ceiling height and the sheet you checked.");
  const updated: BuildingModel = {
    ...model,
    roomMeasurements: model.roomMeasurements!.map((r) =>
      r === source ? { ...source, correction } : r,
    ),
  };
  if (bounds) {
    const part = source.parts.length === 1 ? source.parts[0] : null;
    const z = TrussZone.parse({
      ...bounds,
      levelId: source.levelId,
      roomId: source.roomId,
      label: source.label,
      kind: source.kind,
      upperLevelId: source.upperLevelId,
      ceilingHeight: correction.heightMm,
      heightReview: { basis: "reviewer-entered", note: correction.note.trim() },
      confirmed: false,
      inferred: false,
      evidence: [
        ...source.evidence,
        ...source.heightEvidence,
        ...(part?.evidence ?? []),
      ],
      printedClearMm: part
        ? { width: part.widthMm ?? undefined, depth: part.depthMm ?? undefined }
        : undefined,
    });
    if (!zoneFitsFloor(z, floor))
      throw Error("Keep the outline inside the floor and clear of voids.");
    if (
      model.trussZones?.some(
        (other) =>
          other.id === z.id ||
          (other.levelId === z.levelId && zonesOverlap(z, other)),
      )
    )
      throw Error(
        "This outline overlaps another room. Check the center and dimensions.",
      );
    updated.trussZones = [...(model.trussZones ?? []), z];
  }
  return ModelSchema.parse(updated);
}

// A rejected rectangle may be one part of a room that already has other
// valid parts. Never replace those parts or reuse a printed size across rooms.
export function withheldPart(model: BuildingModel, id: string) {
  const observations = model.unresolvedObservations?.filter(
    (o) => o.id === id && o.kind === "room-zone",
  );
  if (observations?.length !== 1 || model.trussZones?.some((z) => z.id === id))
    return;
  const [o] = observations;
  if (!o.reason.startsWith("Room crosses the floor boundary")) return;
  try {
    const raw = JSON.parse(o.raw);
    if (raw?.label !== o.label) return;
    const matches = model.roomMeasurements?.flatMap((room) =>
      room.roomId === raw.roomId &&
      room.levelId === raw.levelId &&
      room.ceilingType === "flat" &&
      room.kind === raw.kind
        ? room.parts
            .filter(
              (p) =>
                room.label + " — " + p.label === o.label &&
                p.evidence.some(
                  (e) =>
                    e.planId &&
                    o.evidence.some(
                      (a) => a.planId === e.planId && a.page === e.page,
                    ),
                ),
            )
            .map((part) => ({ room, part, o }))
        : [],
    );
    if (matches?.length === 1) return matches[0];
  } catch {
    return;
  }
}
export function addWithheldPart(
  model: BuildingModel,
  id: string,
  bounds: Pick<Zone, "center" | "width" | "depth" | "rotation">,
  note: string,
) {
  const match = withheldPart(model, id);
  if (!match || !note.trim())
    throw Error("Check the source and enter a verification note.");
  const { room, part, o } = match;
  const floor = model.levels.find((l) => l.id === room.levelId);
  const height = room.correction?.heightMm ?? room.ceilingHeightMm;
  const zone = TrussZone.parse({
    ...bounds,
    id,
    label: o.label,
    roomId: room.roomId,
    levelId: room.levelId,
    kind: room.kind,
    upperLevelId: room.upperLevelId,
    confirmed: false,
    inferred: false,
    ceilingHeight: height ?? 0,
    heightUnresolved: height === null,
    heightEstimated: room.heightEstimated && !room.correction,
    printedClearMm: {
      width: part.widthMm ?? undefined,
      depth: part.depthMm ?? undefined,
    },
    evidence: [
      ...o.evidence,
      ...room.heightEvidence,
      { ...o.evidence[0], note: note.trim() },
    ],
  });
  if (
    (part.widthMm && Math.abs(zone.width - part.widthMm) > 25.4) ||
    (part.depthMm && Math.abs(zone.depth - part.depthMm) > 25.4)
  )
    throw Error(
      "Check the printed dimensions and adjacent walls before adding this outline.",
    );
  if (!floor || !zoneFitsFloor(zone, floor))
    throw Error("The outline crosses the floor edge or a void.");
  if (
    model.trussZones?.some(
      (z) => z.levelId === zone.levelId && zonesOverlap(zone, z),
    )
  )
    throw Error(
      "The outline overlaps a neighboring zone. Check its boundaries first.",
    );
  return ModelSchema.parse({
    ...model,
    trussZones: [...(model.trussZones ?? []), zone],
    unresolvedObservations: model.unresolvedObservations?.filter(
      (item) => item !== o,
    ),
    issues: model.issues.map((i) =>
      !i.resolved &&
      i.id.startsWith("rooms-") &&
      i.message === o.label + ": " + o.reason
        ? { ...i, resolved: true, resolution: note.trim() }
        : i,
    ),
  });
}
