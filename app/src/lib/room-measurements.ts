import type { BuildingModel } from "./model";
import type { Zone } from "./trusses";

type Issue = BuildingModel["issues"][number];
// Older compilers only retained feet rounded to two decimals. Require the
// entire rounding interval to pass, and never parse free-form source notes.
export function printedDimension(i: Issue) {
  if (!i.elementId || !/^rooms-.+-\d+$/.test(i.id) || i.severity !== "warning")
    return;
  const match =
    /: traced (width|depth) (\d+\.\d{2}) ft differs from printed clear \1 (\d+\.\d{2}) ft\. Correct walls\/room against the source before confirmation\.$/.exec(
      i.message,
    );
  if (!match) return;
  const axis = match[1] as "width" | "depth";
  return {
    axis,
    target: i.printedMm ?? Number(match[3]) * 304.8,
    tolerance: i.printedMm === undefined ? 25.4 - 1.524 : 25.4,
    original: match[2],
  };
}

/** Recheck both axes after wall fitting. Earlier models only recorded
 * dimensions where the initial trace was already outside tolerance. */
export function roomDimensionConflict(model: BuildingModel, zone: Zone) {
  if (zone.coverageBand === "remainder")
    return "Uncovered edge. Check the missing wall or continue the room through the opening before fitting.";
  if (zone.partialEnd && zone.inferred)
    return "This span ends at a short return or an adjoining part of the same room. Check the full opening and correct the wall before confirming this span.";
  const targets = new Map<
    "width" | "depth",
    { target: number; tolerance: number }
  >();
  for (const axis of ["width", "depth"] as const) {
    const target = zone.printedClearMm?.[axis];
    if (target) targets.set(axis, { target, tolerance: 25.4 });
  }
  if (!zone.printedClearMm) {
    for (const issue of model.issues) {
      if (issue.elementId !== zone.id || issue.resolved) continue;
      const dim = printedDimension(issue);
      if (dim) targets.set(dim.axis, dim);
    }
  }
  for (const axis of ["width", "depth"] as const) {
    const scaled = zone.scaledClearMm?.[axis];
    if (
      !targets.has(axis) &&
      scaled &&
      Math.abs(zone[axis] - scaled) > Math.max(25.4, scaled * 0.021)
    )
      return (
        "The fitted " +
        axis +
        " is " +
        (zone[axis] / 25.4).toFixed(1) +
        " in. The drawing arrows measure about " +
        (scaled / 25.4).toFixed(1) +
        " in at this scale. Verify the printed size and wall faces."
      );
  }
  for (const [axis, dim] of targets) {
    const delta = zone[axis] - dim.target;
    if (Math.abs(delta) > dim.tolerance + 1e-6)
      return (
        "The fitted " +
        axis +
        " is " +
        (zone[axis] / 25.4).toFixed(1) +
        " in. The drawing gives " +
        (dim.target / 25.4).toFixed(1) +
        " in. Check the room and walls before adding these trusses."
      );
  }
}

export function hasEstimatedHeight(zone: Zone, model?: BuildingModel) {
  if (zone.heightReview || zone.heightUnresolved) return false;
  // Drafts created before heightEstimated was persisted have a compiler warning.
  return (
    zone.heightEstimated ??
    !!model?.issues.some(
      (i) =>
        i.elementId === zone.id &&
        /^rooms-.+-\d+$/.test(i.id) &&
        i.message.endsWith(
          ": the ceiling height is a graphical estimate. Verify the local datum against a dimensioned section.",
        ),
    )
  );
}
