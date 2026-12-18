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
