"use client";
import { useState } from "react";
import type { BuildingModel, WallData } from "@/lib/model";
import { opposingPartitions, adjustPartition } from "@/lib/partition-fit";
import { feetInches } from "@/lib/truss-review";
export default function PartitionFit({
  model,
  wall,
  onChange,
}: {
  model: BuildingModel;
  wall: WallData;
  onChange: (m: BuildingModel) => void;
}) {
  const options = opposingPartitions(model, wall);
  const [anchor, setAnchor] = useState("");
  const [inches, setInches] = useState("");
  const [sheet, setSheet] = useState("");
  const [message, setMessage] = useState("");
  const choice = options.find((o) => o.anchor.id === anchor);
  const sources = wall.evidence.filter((e) => e.planId && e.page);
  if (!options.length || !sources.length) return null;
  const delta = choice
    ? choice.sign * (Number(inches) * 25.4 - choice.clear)
    : NaN;
  return (
    <details>
      <summary>Fit partition to drawing</summary>
      <p className="fineprint">
        Check the inside faces on the floor plan. The opposite wall stays fixed.
        Connected partitions adjust with this wall. Use before adding trusses.
      </p>
      <label className="field">
        Fixed opposite wall
        <select
          value={anchor}
          onChange={(e) => {
            setAnchor(e.target.value);
            setMessage("");
            setInches("");
          }}
        >
          <option value="">Choose a wall</option>
          {options.map((o) => (
            <option key={o.anchor.id} value={o.anchor.id}>
              {feetInches(o.clear)} · {o.anchor.label}
            </option>
          ))}
        </select>
      </label>
      {choice && (
        <>
          <label className="field">
            Drawing checked
            <select
              value={sheet}
              onChange={(e) => {
                setSheet(e.target.value);
                setMessage("");
              }}
            >
              <option value="">Choose source sheet</option>
              {sources.map((s, i) => (
                <option key={i} value={i}>
                  {s.sheet} · page {s.page}
                </option>
              ))}
            </select>
          </label>
          {sheet !== "" && sources[Number(sheet)] && (
            <a
              href={
                "/api/plans/" +
                encodeURIComponent(sources[Number(sheet)].planId) +
                "/source#page=" +
                sources[Number(sheet)].page
              }
              target="_blank"
              rel="noreferrer"
            >
              Check sheet ↗
            </a>
          )}
          <label className="field">
            Printed clear distance · inches
            <input
              type="number"
              step="any"
              min="4"
              value={inches}
              onChange={(e) => {
                setInches(e.target.value);
                setMessage("");
              }}
            />
          </label>
          {inches && (
            <p>
              {Math.abs(delta) > 100
                ? "The difference exceeds 100 mm. Check the walls and dimensions."
                : "Move " +
                  (Math.abs(delta) / 25.4).toFixed(2) +
                  " in " +
                  (delta * choice.sign > 0 ? "away from" : "toward") +
                  " the fixed wall."}
            </p>
          )}
          <button
            type="button"
            disabled={
              !sources[Number(sheet)] ||
              !sheet ||
              !inches ||
              Math.abs(delta) > 100 ||
              Math.abs(delta) < 0.01
            }
            onClick={() => {
              try {
                const src = sources[Number(sheet)];
                const next = adjustPartition(
                  model,
                  wall.id,
                  choice.axis,
                  delta,
                  {
                    ...src,
                    region: null,
                    note:
                      "Reviewer set " +
                      inches +
                      " in clear between " +
                      wall.label +
                      " and " +
                      choice.anchor.label +
                      ".",
                  },
                );
                onChange(next);
                setInches("");
                setMessage(
                  "Partition adjusted. Review adjacent rooms before saving.",
                );
              } catch (e) {
                setMessage(
                  e instanceof Error ? e.message : "Check the selected walls.",
                );
              }
            }}
          >
            Apply wall adjustment
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </details>
  );
}
