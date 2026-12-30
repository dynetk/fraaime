import { MOCK_ESTIMATE_SETTINGS } from "./estimate-settings";
import type { BuildingModel } from "./model";

// Use the whole model, even when the viewer is showing just one story.
export function concreteSlabLevels(model: BuildingModel) {
  const ids = new Set<string>();
  if ((model.estimate ?? MOCK_ESTIMATE_SETTINGS).concreteSlab) {
    const bottom = Math.min(...model.levels.map((level) => level.elevation));
    for (const level of model.levels)
      if (level.elevation === bottom) ids.add(level.id);
  }
  return ids;
}

// Component elevations are relative to their floor. Keep overhead framing.
export function isSlabFraming(
  component: BuildingModel["components"][number],
  slabLevels: ReadonlySet<string>,
) {
  return (
    (component.kind === "joist" || component.kind === "truss") &&
    slabLevels.has(component.levelId) &&
    component.elevation <= 0
  );
}
