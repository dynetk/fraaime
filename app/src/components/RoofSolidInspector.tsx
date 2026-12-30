import { useMemo } from "react";
import type { BuildingModel } from "@/lib/model";
import { surfaceTrusses } from "@/lib/preview-trusses";
import { crossesChimney, type roofFeatureItems } from "@/lib/roof-features";

const inches = (mm: number) => Number((mm / 25.4).toFixed(3));

export function RoofSolidInspector({
  model,
  feature,
  spacing,
  readOnly,
  onChange,
}: {
  model: BuildingModel;
  feature: ReturnType<typeof roofFeatureItems>[number];
  spacing: number;
  readOnly: boolean;
  onChange: (model: BuildingModel) => void;
}) {
  const { solid, location, index } = feature;
  const crossings = useMemo(() => {
    if (solid?.type !== "chimney" || !location || feature.hidden) return;
    const roof = model.roofs.find((r) => r.id === location.roofId);
    if (!roof) return;
    try {
      return new Set(
        surfaceTrusses(model, roof, spacing)
          .filter((m) => crossesChimney(location.center, solid, m.start, m.end))
          .map((m) => m.trussId),
      ).size;
    } catch {
      return;
    }
  }, [model, solid, location, spacing, feature.hidden]);
  if (!solid) return null;
  const roof = model.roofs.find((r) => r.id === location?.roofId);
  const ring =
    solid.type === "parapet" && roof
      ? solid.ring
        ? roof.voids?.[solid.ring - 1]
        : roof.vertices
      : undefined;
  const edge = solid.type === "parapet" ? solid.edge : 0;
  const a = ring?.[edge],
    b = ring?.[(edge + 1) % ring.length];
  function field(label: string, key: string, value: number, max: number) {
    const initial = inches(value);
    return (
      <label className="field">
        {label} (in)
        <input
          type="number"
          key={index + ":" + key + ":" + value}
          disabled={readOnly}
          step="any"
          min="0"
          max={max / 25.4}
          defaultValue={initial}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const input = e.currentTarget,
              v = input.valueAsNumber;
            if (v === initial) return;
            if (!Number.isFinite(v) || v <= 0 || v * 25.4 > max) {
              input.value = String(initial);
              return;
            }
            const next = structuredClone(model);
            const row = next.roofFeatures![index];
            Object.assign(row.solid!, { [key]: v * 25.4 });
            row.edited = true;
            onChange(next);
          }}
        />
      </label>
    );
  }
  return (
    <>
      {feature.edited && (
        <p>
          <strong>Manually adjusted</strong>
        </p>
      )}
      {solid.type === "chimney" ? (
        <>
          <p>
            Fireplace aligned with the roof plan. Width and rise come from
            drawing dimensions. Depth is estimated from the plan and section.
          </p>
          <div className="roof-dimensions">
            {field("Width", "width", solid.width, 20000)}
            {field("Depth", "depth", solid.depth, 10000)}
            {field("Rise", "rise", solid.rise, 10000)}
          </div>
          <p>
            The roof reference is {inches(solid.referenceOffset)}″ above the
            modeled roof. The chimney extends{" "}
            {inches(solid.referenceOffset + solid.rise)}″ above the roof in
            total.
          </p>
          {crossings !== undefined && crossings > 0 && (
            <p>
              <strong>
                {crossings} preview{" "}
                {crossings === 1 ? "truss crosses" : "trusses cross"} the
                footprint.
              </strong>{" "}
              Verify the flue and opening before adjusting framing.
            </p>
          )}
        </>
      ) : (
        <>
          {a && b && (
            <p>
              <strong>
                Roof edge ·{" "}
                {Math.round(
                  (Math.hypot(a[0] - b[0], a[2] - b[2]) / 304.8) * 100,
                ) / 100}{" "}
                ft
              </strong>
            </p>
          )}
          <p>
            {solid.basis === "conflict" ? (
              <strong>
                Spot elevations differ along this edge. Verify where the height
                changes. The initial model uses the typical section height.
              </strong>
            ) : solid.basis === "return" ? (
              "Short return inferred between two matched edges."
            ) : solid.basis === "spot" ? (
              "Height comes from a spot elevation at this edge."
            ) : (
              "Height uses the typical section detail."
            )}{" "}
            Thickness is estimated from{" "}
            {solid.basis === "return" ? "adjacent runs" : "roof plan lines"}.
          </p>
          <div className="roof-dimensions">
            {field("Height", "height", solid.height, 3000)}
            {field("Thickness", "thickness", solid.thickness, 1000)}
          </div>
        </>
      )}
      <label>
        <input
          type="checkbox"
          checked={!feature.hidden}
          disabled={readOnly}
          onChange={(e) => {
            const next = structuredClone(model);
            next.roofFeatures![index].hidden = !e.target.checked;
            onChange(next);
          }}
        />{" "}
        Show in 3D and exports
      </label>
    </>
  );
}
