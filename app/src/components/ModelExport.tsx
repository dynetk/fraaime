"use client";
import { useRef, useState } from "react";
import type { BuildingModel } from "@/lib/model";
import { currentModelSnapshot } from "@/lib/model-snapshot";

const formats = [
  [
    "json",
    "Fraaime",
    "Keep an editable copy with the current settings, evidence and quantities. Only JSON can be imported back into Fraaime.",
  ],
  [
    "pdf",
    "Floor plans",
    "One 17 × 11 in sheet per floor with walls, openings and overall dimensions. For review only.",
  ],
  [
    "dxf",
    "AutoCAD",
    "Open this layered 3D face mesh in AutoCAD. Drawing units are millimeters.",
  ],
  [
    "dae",
    "SketchUp",
    "Choose File → Import in SketchUp and select the COLLADA file. Enable merging of coplanar faces if available.",
  ],
  [
    "ifc",
    "Archicad / BIMx",
    "Open this IFC4 model in Archicad, then publish a BIMx Hyper-model there. BIMx cannot open the IFC file directly.",
  ],
  [
    "glb",
    "3D viewers",
    "Open this self-contained binary glTF model in Blender or a compatible 3D viewer.",
  ],
] as const;
type Format = (typeof formats)[number][0];

async function generate(
  model: BuildingModel,
  format: Format,
  framing: boolean,
) {
  if (format === "json")
    return new Blob([JSON.stringify(currentModelSnapshot(model), null, 2)], {
      type: "application/json",
    });
  if (format === "pdf") {
    const { planPDF } = await import("@/lib/exports/plans");
    return new Blob([new Uint8Array(await planPDF(model))], {
      type: "application/pdf",
    });
  }
  const { exportParts } = await import("@/lib/exports/geometry");
  const parts = exportParts(model, framing);
  if (format === "ifc") {
    const { ifc } = await import("@/lib/exports/ifc");
    return new Blob([ifc(model, parts)], { type: "application/x-step" });
  }
  const { dxf, collada, glb } = await import("@/lib/exports/mesh");
  if (format === "glb")
    return new Blob([await glb(parts)], { type: "model/gltf-binary" });
  if (format === "dae")
    return new Blob([collada(parts)], { type: "model/vnd.collada+xml" });
  return new Blob([dxf(parts)], { type: "image/vnd.dxf" });
}

export default function ModelExport({
  model,
  framing,
  disabled,
}: {
  model: BuildingModel;
  framing: boolean;
  disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<Format>("json");
  const [frame, setFrame] = useState(framing);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const threeD = format !== "json" && format !== "pdf";
  async function download() {
    setWorking(true);
    setError("");
    try {
      const blob = await generate(model, format, frame);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const stem =
        model.name
          .replace(/[^\p{L}\p{N}._-]+/gu, "-")
          .replace(/^[.-]+|[.-]+$/g, "")
          .slice(0, 65) || "fraaime";
      link.href = url;
      link.download =
        format === "json"
          ? "fraaime-model.json"
          : stem +
            (threeD ? (frame ? "-framing" : "-shell") : "-plans") +
            "." +
            format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      dialog.current?.close();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to create the download.",
      );
    } finally {
      setWorking(false);
    }
  }
  return (
    <>
      <button
        disabled={disabled}
        onClick={() => {
          setFrame(framing);
          setError("");
          dialog.current?.showModal();
        }}
      >
        Export model ↓
      </button>
      <dialog
        ref={dialog}
        className="question-dialog export-dialog"
        aria-labelledby="export-title"
        onCancel={(e) => {
          if (working) e.preventDefault();
        }}
      >
        <h2 id="export-title">Export model</h2>
        <p>Includes all floors and current edits, even before saving.</p>
        <fieldset disabled={working}>
          <legend>File format</legend>
          <div className="export-formats">
            {formats.map(([ext, title]) => (
              <label key={ext}>
                <input
                  type="radio"
                  name="format"
                  value={ext}
                  checked={format === ext}
                  onChange={() => {
                    setFormat(ext);
                    setError("");
                  }}
                />
                <span>{title}</span>
                <b>{ext.toUpperCase()}</b>
              </label>
            ))}
          </div>
        </fieldset>
        <p aria-live="polite">{formats.find(([ext]) => ext === format)?.[2]}</p>
        {threeD && (
          <fieldset disabled={working}>
            <legend>3D geometry</legend>
            <div className="export-formats">
              {[true, false].map((option) => (
                <label key={String(option)}>
                  <input
                    type="radio"
                    name="geometry"
                    checked={frame === option}
                    onChange={() => {
                      setFrame(option);
                      setError("");
                    }}
                  />
                  {option ? "Framing" : "Building shell"}
                </label>
              ))}
            </div>
            <p>
              Includes roofs even when hidden. Mesh geometry is for coordination
              only.
            </p>
          </fieldset>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button disabled={working} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="primary" disabled={working} onClick={download}>
            {working ? "Preparing file…" : "Download " + format.toUpperCase()}
          </button>
        </div>
      </dialog>
    </>
  );
}
