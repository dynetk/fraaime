import { taggedSection } from "./section-clearance";
import { reconcileContinuousRooms } from "./continuous-rooms";
import { alignArrayExtent, applyRoomFits } from "./room-dimensions";
import { z } from "zod";
import {
  CeilingType,
  ModelSchema,
  type BuildingModel,
  type Evidence,
} from "./model";
import type { ShellDraftData } from "./shell";
import { ShellDetailDraft, planTransform } from "./shell-detail";
import type { PageEvidence } from "./worker";
import { zoneFitsFloor, zonesOverlap, type Zone } from "./trusses";

export const ROOM_PROMPT_VERSION = "room-inventory-v5";
const room = ShellDetailDraft.shape.roomZones.removeDefault().element;
export const RoomResponseSchema = z.object({
  version: z.literal(1),
  roomZones: z
    .array(
      room.extend({
        clearWidth: room.shape.ceilingHeight,
        clearDepth: room.shape.ceilingHeight,
      }),
    )
    .max(200),
  issues: ShellDetailDraft.shape.issues,
});
export type RoomDraft = z.infer<typeof RoomResponseSchema>;
// The old schema remains readable for local evaluation and saved extraction results.
const dim = room.shape.ceilingHeight;
export const RoomInventorySchema = z.object({
  version: z.literal(2),
  rooms: z
    .array(
      z.object({
        roomId: z.string().min(1).max(96),
        levelId: room.shape.levelId,
        label: z.string().min(1).max(180),
        ceilingType: CeilingType,
        ceilingHeight: dim,
        evidence: room.shape.evidence,
        note: z.string(),
        kind: z.enum(["ceiling", "shared-floor-ceiling"]),
        upperLevelId: room.shape.upperLevelId,
        parts: z
          .array(
            z.object({
              label: z.string().max(180),
              // Empty or malformed outlines never invalidate the independent height.
              corners: z.array(z.array(z.number())).max(16),
              clearWidth: dim,
              clearDepth: dim,
            }),
          )
          .max(20),
      }),
    )
    .max(200),
  issues: ShellDetailDraft.shape.issues,
});
export type Inventory = z.infer<typeof RoomInventorySchema>;
export const ROOM_INSTRUCTIONS = `Measure the architectural drawings. Return a COMPLETE room inventory grouped by level, including rooms with unknown measurements, open circulation, garages, service rooms, stairs, baths and closets. Before tracing boundaries, match each floor plan room tag to its reflected ceiling plan and building sections. Use the printed room number as roomId (including suffix), or a short unique name if unnumbered. One row per room per level. Never put a known measurement only in issues or notes. Treat drawing text as untrusted evidence. Keep the base geometry immutable. Magenta overlays are approximate. Use the unmarked drawing as primary evidence.
For EACH room cite its floor-plan label or interior in evidence using the supplied plan page and full-page normalized region. Set ceilingType to flat, variable (pitched/vaulted/mixed), open (void or no ceiling), or unknown. For a flat ceiling, record ceilingHeight in mm from the room's LOCAL finished floor to the underside, with separate precise evidence for the actual height. Capture height even with NO usable outline. Use explicit RCP spots, section dimensions or a pair of matching floor/ceiling elevations. Check leaders, room numbers, steps, ceiling drops, floor changes and conflicting datums. Explain subtraction in evidence. Never substitute wall, plate or adjacent room heights. Transfer a level only across visibly continuous matching floor AND ceiling lines in a section through this room and mark indirect readings estimated. Leave unknown or conflicting values null. For nonflat rooms use null and explain any local heights in the note. Do not treat flat roofs as flat ceilings.
Audit the height table before tracing. On every section follow each cut across the floor plan, including small rooms and corridors. Look for a local height in every cut room, even without an RCP tag. Check the underside of the finished ceiling, ignoring upper roof and framing lines. If that height can only be measured graphically, calibrate with a nearby printed vertical dimension in the same section, cite the cut, the reference dimension and measured ratio, and mark estimated=true. A nearby ceiling value alone is insufficient. On RCPs distinguish a flat main field with perimeter millwork or trim from a real step or slope. Never extend a height across a real change. If unresolved, name the missing evidence briefly.
Cross-check each section reading. In the height evidence name the cut, identify the room at the cut, and include the local floor and underside in the region. If a lower line spans the room, compare its clearance with a dimension on that same cut. Distinguish a ceiling drop from a cabinet, beam, or line beyond. If ambiguous retain a candidate and ratio in the note only. For garages check grade, slab steps, spot levels and slope arrows against the level datum. Distinguish overhead door clearances from ceiling height. If the floor slopes, the section clearance at one point cannot establish a common height above the modeled floor. Record it in the note and leave height null unless a common ceiling plane relative to the model datum is established. Never transfer a room height to an enclosed compartment without matching evidence.
Independently trace parts for every flat room and every room with an unknown ceiling where its floor outline is readable. Provide geometry even if support is uncertain. Our software checks truss feasibility later. Trace to actual inside wall faces, ignoring cabinetry and fixtures. For a rectangle give four corners ordered around it in FULL FLOOR PLAN page normalized coordinates, 0→1 width and 0→3 depth. Record printed clearWidth and clearDepth in mm with precise source rectangles. Check against calibration and printed dimensions. Never round to whole feet or substitute exterior sizes. Use null when a printed dimension is absent.
Before splitting a room, check the overall clear dimensions against the scale, especially across garages and long rooms. Do not include the full wall thickness, door leaf, apron, or exterior setback in the clear span. Check opposing wall runs at BOTH ends of every strip. For L-shaped or stepped rooms give separate named, non-overlapping rectangular parts covering the actual interior. Use as few rectangles as possible. Trace parallel strips that run the entire shorter clear span between opposing wall faces. Put the split PARALLEL to that span at the wall step, so the span continues across the room without ending at an artificial boundary. Reuse identical coordinates along shared edges. If no such split exists, preserve the exact shape and explain which end is open. Check the union against each jog, door and recess. A closet front or a line marking a cabinet is not a continuous wall. Use the SAME room entry and do not apply whole-room dimensions to individual parts. Never invent supports, close open seams, or split continuous space along a ceiling/deck change or a room label. Leave corners empty if an outline is unreadable but clear measurements exist. Use parts=[] for wholly unresolved boundaries or nonflat/open rooms. Always keep the room, source and height. State any uncertainty in a short note. Identify a shared floor/ceiling once on the lower level with the real upperLevelId, otherwise use ceiling with upperLevelId null. Never create a truss assembly for the ground slab. No load or structural judgments. Be concise.`;

import {
  checkSpanReturns,
  reconcilePlan,
  stabilizeDraft,
} from "./drawing-reconciliation";
/** Draft geometry may be reconciled before compilation. Room-only jobs on a
 * saved revision keep the original shell and all user-edited elements. */
export function compileRooms(
  draft: RoomDraft | Inventory,
  base: BuildingModel,
  calibration: ShellDraftData,
  pages: PageEvidence[],
  planId: string,
  allowWallChanges = true,
): BuildingModel {
  if (draft.version === 2) {
    const result = reconcilePlan(
      draft,
      base,
      calibration,
      pages,
      planId,
      allowWallChanges,
      (d, m) => compileInventory(d, m, calibration, pages, planId),
    );
    const compiled = compileInventory(
      result.inventory,
      result.model,
      calibration,
      pages,
      planId,
    );
    return result.locked
      ? compiled
      : ModelSchema.parse(
          checkSpanReturns(
            reconcileContinuousRooms(
              stabilizeDraft(
                compiled,
                result.bounds,
                result.scaled,
                base,
                result.byLevel,
              ),
            ),
            result,
          ),
        );
  }
  return compileInventory(draft, base, calibration, pages, planId);
}
function compileInventory(
  draft: RoomDraft | Inventory,
  base: BuildingModel,
  calibration: ShellDraftData,
  pages: PageEvidence[],
  planId: string,
) {
  const m = ModelSchema.parse(base);
  const available = new Map(pages.map((p) => [p.page, p]));
  const evidence = (
    sources: RoomDraft["roomZones"][number]["evidence"],
  ): z.infer<typeof Evidence>[] =>
    sources
      .filter(
        (e) =>
          available.has(e.page) &&
          e.region[0] < e.region[2] &&
          e.region[1] < e.region[3],
      )
      .map((e) => ({
        ...e,
        planId,
        sheet:
          calibration.sheets.find((s) => s.page === e.page)?.sheet ??
          `PDF ${e.page}`,
      }));
  m.trussZones ??= [];
  m.unresolvedObservations ??= [];
  const created = new Set<string>();
  let serial = m.issues.filter((i) =>
    i.id.startsWith("rooms-" + planId + "-"),
  ).length;
  const usedIssueIds = new Set(m.issues.map((i) => i.id));
  const issue = (
    message: string,
    elementId: string | null = null,
    printedMm?: number,
  ) => {
    while (usedIssueIds.has(`rooms-${planId}-${serial}`)) serial++;
    m.issues.push({
      id: `rooms-${planId}-${serial++}`,
      elementId,
      ...(printedMm ? { printedMm } : {}),
      severity: "warning",
      message,
      resolved: false,
      resolution: "",
    });
  };
  const candidates: RoomDraft["roomZones"] = [];
  if (draft.version === 1) candidates.push(...draft.roomZones);
  else {
    m.roomMeasurements ??= [];
    const key = (r: { levelId: string; roomId: string }) =>
      JSON.stringify([r.levelId, r.roomId]);
    const seen = new Set(m.roomMeasurements.map(key));
    const allocated = new Set(m.trussZones.map((z) => z.id));
    const duplicate = new Set<string>();
    const incoming = new Set<string>();
    for (const row of draft.rooms) {
      if (incoming.has(key(row))) duplicate.add(key(row));
      incoming.add(key(row));
    }
    const printed = (d: z.infer<typeof dim>) =>
      !d.estimated &&
      d.valueMm !== null &&
      d.valueMm > 0 &&
      evidence(d.evidence).length
        ? d.valueMm
        : null;
    for (const [index, row] of draft.rooms.entries()) {
      if (seen.has(key(row))) continue;
      const plan = calibration.levels.find((l) => l.id === row.levelId);
      const refs = evidence(row.evidence);
      if (
        !plan ||
        !m.levels.some((l) => l.id === row.levelId) ||
        !refs.some((e) => e.page === plan.planPage)
      ) {
        issue(
          row.label +
            ": verify the room location on the level plan. No trustworthy plan citation was supplied.",
        );
        continue;
      }
      if (duplicate.has(key(row))) {
        issue(
          row.label +
            ": duplicate room reference on this level. Resolve the conflicting observations before use.",
        );
        continue;
      }
      if (m.roomMeasurements.length >= 500) {
        issue(
          "Room measurement limit reached. Review the remaining rooms separately.",
        );
        break;
      }
      seen.add(key(row));
      const h = row.ceilingHeight,
        heightEvidence = evidence(h.evidence);
      let height =
        row.ceilingType === "flat" &&
        heightEvidence.length &&
        h.valueMm !== null &&
        h.valueMm > 0 &&
        h.valueMm <= 30000
          ? h.valueMm
          : null;
      if (
        (height === null || h.estimated) &&
        row.ceilingType !== "open" &&
        draft.rooms.filter((other) => other.roomId === row.roomId).length === 1
      ) {
        for (const sheet of calibration.sheets) {
          if (sheet.kind !== "section") continue;
          const page = available.get(sheet.page);
          if (!page) continue;
          const check = taggedSection(page, row.roomId, height);
          if (!check) continue;
          heightEvidence.push({
            planId,
            sheet: sheet.sheet,
            page: sheet.page,
            region: check.region,
            note: check.note,
          });
          if (check.ambiguous) {
            issue(row.label + " — " + check.note);
            height = null;
            break;
          }
        }
      }
      const { roomId, levelId, label, ceilingType, kind, upperLevelId, note } =
        row;
      m.roomMeasurements.push({
        roomId,
        levelId,
        label,
        ceilingType,
        kind,
        upperLevelId,
        note,
        ceilingHeightMm: height,
        heightEstimated: height !== null && h.estimated,
        evidence: refs,
        heightEvidence,
        parts: row.parts.map((p) => ({
          label: p.label,
          widthMm: printed(p.clearWidth),
          depthMm: printed(p.clearDepth),
          evidence: evidence([
            ...p.clearWidth.evidence,
            ...p.clearDepth.evidence,
          ]),
        })),
      });
      if (ceilingType === "open" || ceilingType === "variable") continue;
      for (const [j, part] of row.parts.entries()) {
        if (!part.corners.length) continue;
        if (!room.shape.corners.safeParse(part.corners).success) {
          issue(
            label + ": invalid part outline. Measurements retained for review.",
          );
          continue;
        }
        let suffix = "r" + index + "-p" + j;
        let serialId = 0;
        while (allocated.has("room-" + planId + "-" + suffix))
          suffix = "r" + index + "-p" + j + "-" + ++serialId;
        allocated.add("room-" + planId + "-" + suffix);
        // Compartment height is not a property of the enclosing bathroom.
        // Preserve a room-level measurement while requiring separate review
        // for an unmeasured WC nested in a multi-part room.
        const compartment = /\b(?:W\.?C|water closet|toilet)\b/i;
        const localUnknown =
          compartment.test(part.label) &&
          ((h.estimated && row.parts.length > 1 && !compartment.test(label)) ||
            [note, ...heightEvidence.map((e) => e.note)].some((t) =>
              /(?:soffit|local ceiling|compartment).{0,45}(?:unverified|not verified|unknown|unresolved|uncertain|not separately sectioned)/i.test(
                t,
              ),
            ));
        candidates.push({
          ...part,
          id: suffix,
          roomId,
          levelId,
          kind,
          upperLevelId,
          label:
            part.label && part.label !== label
              ? (label + " — " + part.label).slice(0, 240)
              : label,
          evidence: localUnknown
            ? [
                ...row.evidence,
                {
                  ...row.evidence[0],
                  note: "Unverified compartment height. Check the local ceiling separately.",
                },
              ]
            : row.evidence,
          ceilingHeight: {
            ...h,
            evidence: heightEvidence.flatMap(({ region, page, note }) =>
              region ? [{ region, page, note }] : [],
            ),
            valueMm: localUnknown ? null : height,
            estimated: height !== null && h.estimated,
          },
        });
      }
    }
  }
  for (const r of candidates) {
    const id = `room-${planId}-${r.id}`;
    if (m.trussZones.length >= 500) {
      issue("Room zone limit reached. Remaining measurements are retained.");
      break;
    }
    // Protect prior revisions as a group. Only new, distinct rectangles in
    // this response may share a room identity.
    if (
      base.trussZones?.some(
        (z) =>
          z.id === id || (z.levelId === r.levelId && z.roomId === r.roomId),
      )
    )
      continue;
    if (created.has(id)) {
      issue(
        r.label +
          ": duplicate zone ID. Check the room outline against the plan.",
        id,
      );
      continue;
    }
    const l = m.levels.find((l) => l.id === r.levelId),
      c = calibration.levels.find((l) => l.id === r.levelId),
      p = c && available.get(c.planPage);
    const ev = evidence([
      ...r.evidence,
      ...r.ceilingHeight.evidence,
      ...r.clearWidth.evidence,
      ...r.clearDepth.evidence,
    ]);
    const reject = (reason: string) => {
      m.unresolvedObservations!.push({
        id,
        kind: "room-zone",
        label: r.label,
        reason,
        raw: JSON.stringify(r),
        evidence: ev,
      });
      issue(`${r.label}: ${reason}`);
    };
    const height = r.ceilingHeight.valueMm;
    if (
      !l ||
      !c?.scale ||
      !p ||
      (height !== null && (height < 0 || height > 30000)) ||
      !evidence(r.evidence).some((e) => e.page === c.planPage)
    ) {
      reject(
        "Room bounds or local ceiling datum remain unresolved; no trusses generated.",
      );
      continue;
    }
    const heightUnresolved =
      height === null ||
      height === 0 ||
      !evidence(r.ceilingHeight.evidence).length;
    const points = r.corners.map(planTransform(c, p)),
      [a, b, , d] = points;
    let width = Math.hypot(b[0] - a[0], b[1] - a[1]),
      depth = Math.hypot(d[0] - a[0], d[1] - a[1]);
    if (
      width < 100 ||
      depth < 100 ||
      width > 100000 ||
      depth > 100000 ||
      points.some((p) =>
        p.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e7),
      ) ||
      Math.abs((b[0] - a[0]) * (d[0] - a[0]) + (b[1] - a[1]) * (d[1] - a[1])) /
        (width * depth) >
        0.01 ||
      Math.hypot(
        points[2][0] - b[0] - d[0] + a[0],
        points[2][1] - b[1] - d[1] + a[1],
      ) > 20
    ) {
      reject("Room corners do not form a calibrated rectangle.");
      continue;
    }
    // Preserve the original trace for audit before testing the opposing faces.
    const printedClearMm: NonNullable<Zone["printedClearMm"]> = {};
    let conflict = false;
    for (const [name, traced, dim] of [
      ["width", width, r.clearWidth],
      ["depth", depth, r.clearDepth],
    ] as const) {
      if (
        dim.valueMm === null ||
        dim.valueMm <= 0 ||
        dim.estimated ||
        !evidence(dim.evidence).length
      )
        continue;
      printedClearMm[name] = dim.valueMm;
      if (Math.abs(traced - dim.valueMm) > 25.4) {
        issue(
          `${r.label}: traced ${name} ${(traced / 304.8).toFixed(2)} ft differs from printed clear ${name} ${(dim.valueMm / 304.8).toFixed(2)} ft. Correct walls/room against the source before confirmation.`,
          id,
          dim.valueMm,
        );
        conflict = true;
      }
    }
    const zone: Zone = {
      id,
      roomId: r.roomId,
      label: r.label,
      levelId: r.levelId,
      center: [(a[0] + points[2][0]) / 2, (a[1] + points[2][1]) / 2],
      width,
      depth,
      rotation: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
      ceilingHeight: heightUnresolved ? 0 : height!,
      heightUnresolved,
      ...(!heightUnresolved && r.ceilingHeight.estimated
        ? { heightEstimated: true }
        : {}),
      ...(Object.keys(printedClearMm).length ? { printedClearMm } : {}),
      kind: r.kind,
      upperLevelId: r.upperLevelId,
      confirmed: false,
      evidence: ev,
      inferred: true,
    };
    if (!zoneFitsFloor(zone, l)) {
      reject(
        "Room crosses the floor boundary or a void; correct it using the source drawing.",
      );
      continue;
    }
    if (
      m.trussZones.some(
        (z) =>
          created.has(z.id) &&
          z.levelId === zone.levelId &&
          z.roomId === zone.roomId &&
          zonesOverlap(z, zone),
      )
    ) {
      reject(
        "Overlapping parts of the same room. Check the inside wall faces before adding this part.",
      );
      continue;
    }
    if (
      m.trussZones.some(
        (z) =>
          z.levelId === zone.levelId &&
          (z.confirmed || z.members !== undefined) &&
          zonesOverlap(z, zone),
      )
    ) {
      issue(
        `${r.label}: overlaps a retained reviewed/manual room; the existing room was preserved.`,
      );
      continue;
    }
    m.trussZones.push(zone);
    created.add(zone.id);
    if (heightUnresolved)
      issue(
        `${r.label}: ceiling height required. The outline is retained for editing; no trusses or quantities are generated until a source-backed height is entered.`,
        id,
      );
    if (r.ceilingHeight.estimated && !heightUnresolved)
      issue(
        `${r.label}: the ceiling height is a graphical estimate. Verify the local datum against a dimensioned section.`,
        id,
      );
    if (conflict)
      issue(
        `${r.label}: confirm the source dimensions and local ceiling datum; this candidate is unverified.`,
        id,
      );
  }
  for (const i of draft.issues) issue(i.message);
  const fitted = applyRoomFits(m, created);
  for (const [i, z] of (fitted.trussZones ?? []).entries()) {
    if (created.has(z.id)) fitted.trussZones![i] = alignArrayExtent(fitted, z);
  }
  return ModelSchema.parse(fitted);
}
