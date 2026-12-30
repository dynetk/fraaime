import type { EstimateSettings } from "@/lib/estimate-settings";

export default function ConcreteSlabOption({
  settings,
  onSettings,
}: {
  settings: EstimateSettings;
  onSettings: (settings: EstimateSettings) => void;
}) {
  return (
    <label>
      <input
        type="checkbox"
        checked={settings.concreteSlab}
        onChange={(e) =>
          onSettings({ ...settings, concreteSlab: e.target.checked })
        }
      />{" "}
      Concrete slab on lowest floor
    </label>
  );
}
