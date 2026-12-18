"use client";
import { useState } from "react";
import { length, formatFeet, type BuildingModel } from "@/lib/model";
import { applyPlacement, type placementPreviews } from "@/lib/placement-review";

export type SourceLink = (
  e: BuildingModel["walls"][number]["evidence"][number],
) => void;
export default function PlacementReview({
  model,
  preview,
  onChange,
  onError,
  onSource,
}: {
  model: BuildingModel;
  preview: ReturnType<typeof placementPreviews>[number];
  onChange: (m: BuildingModel) => void;
  onError: (s: string) => void;
  onSource: SourceLink;
}) {
  const [note, setNote] = useState("");
  const { opening: o, wall: w, estimatedSill } = preview;
  const span = length(w);
  const top = w.topProfile ?? [
    [0, w.height],
    [1, w.height],
  ];
  const h = Math.max(...top.map((p) => p[1]));
  const evidence = [
    ...new Map(o.evidence.map((e) => [e.page + "-" + e.note, e])).values(),
  ];
  return (
    <details className="review-note">
      <summary>
        Preview {o.tag} · {formatFeet(o.width)} × {formatFeet(o.height)}
      </summary>
      <p>
        {w.label} · {formatFeet(o.offset)} from wall start ·{" "}
        {estimatedSill ? "assumed " : ""}sill / threshold {formatFeet(o.sill)}
      </p>
      <svg
        role="img"
        aria-label={"Wall elevation with proposed opening " + o.tag}
        viewBox={"0 0 " + span + " " + h}
        style={{ display: "block", width: "100%", maxHeight: 200 }}
      >
        <polygon
          points={[
            "0," + h,
            ...top.map(([f, y]) => [f * span, h - y].join(",")),
            span + "," + h,
          ].join(" ")}
          fill="#e5e5e5"
        />
        {[...model.openings.filter((x) => x.wallId === w.id), o].map((x) => (
          <rect
            key={x.id}
            x={x.offset}
            y={h - x.sill - x.height}
            width={x.width}
            height={x.height}
            fill={x === o ? "#fff583" : "white"}
            vectorEffect="non-scaling-stroke"
            stroke="#444"
          />
        ))}
      </svg>
      <p>
        Yellow shows a possible fit. Verify the position, schedule size, sill
        and conflicting dimensions before adding it to framing and quantities.
      </p>
      {evidence.map((e, n) => (
        <p key={n}>
          <button onClick={() => onSource(e)}>
            {e.sheet || "Page " + e.page}
          </button>{" "}
          {e.note}
        </p>
      ))}
      <label>
        Verification note
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Sheet and dimensions checked"
          maxLength={800}
        />
      </label>
      <button
        disabled={!note.trim()}
        onClick={() => {
          try {
            onChange(applyPlacement(model, preview, note));
          } catch (e) {
            onError((e as Error).message);
          }
        }}
      >
        Add verified opening {o.tag}
      </button>
      <small> Save changes to keep this edit.</small>
    </details>
  );
}
