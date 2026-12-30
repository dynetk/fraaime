import type { BuildingModel } from "./model";

export type RoofFeature = NonNullable<BuildingModel["roofFeatures"]>[number];

export function roofFeatureItems(model: BuildingModel) {
  let drain = 0,
    overhang = 0;
  return (model.roofFeatures ?? []).map((feature, i) => {
    const { kind, inches, location } = feature;
    const dimension = inches
      ? " · " +
        (inches >= 12 ? Math.floor(inches / 12) + "′ " : "") +
        (inches % 12) +
        "″"
      : "";
    const label =
      kind === "chimney"
        ? "Chimney"
        : kind === "parapet"
          ? "Parapet" + dimension
          : kind === "overhang"
            ? "Overhang " + ++overhang + dimension
            : location
              ? "Roof drain " + ++drain
              : "Roof drain callout";
    return { ...feature, label, id: "roof-feature:" + i };
  });
}
