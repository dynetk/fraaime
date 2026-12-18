"use client";
import { hasEstimatedHeight } from "@/lib/room-measurements";
import { useState } from "react";
import type { BuildingModel } from "@/lib/model";
import {
  feetInches,
  individualHeightNeeded,
  matchingHeightParts,
  previewRoomTrusses,
  roomName,
  roomHeight,
} from "@/lib/truss-review";

export default function TrussHeightReview({
  model,
  levelId,
  onChange,
  onError,
  onEdit,
}: {
  model: BuildingModel;
  levelId: string;
  onChange: (m: BuildingModel) => void;
  onError: (s: string) => void;
  onEdit: (id: string) => void;
}) {
  const level = model.levels.find((l) => l.id === levelId);
  const rooms = (model.trussZones ?? []).filter(
    (z) =>
      z.levelId === levelId &&
      !z.confirmed &&
      z.members === undefined &&
      z.kind !== "slab-on-grade",
  );
  const [selected, setSelected] = useState(() =>
    rooms.filter((z) => !individualHeightNeeded(z, model)).map((z) => z.id),
  );
  const [height, setHeight] = useState(() =>
    level ? String(+(level.height / 304.8).toFixed(4)) : "",
  );
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<{
    input: BuildingModel;
    result: ReturnType<typeof previewRoomTrusses>;
  } | null>(null);
  const [message, setMessage] = useState("");
  if (!level) return null;
  const result = preview?.input === model ? preview.result : null;
  const change = () => {
    setPreview(null);
    setMessage("");
  };
  const chosen = rooms.filter((z) => selected.includes(z.id));
  const estimated = rooms.filter((z) => hasEstimatedHeight(z, model)).length;
  const missing = rooms.filter((z) => z.heightUnresolved).length;
  const suggestion = height.trim() ? Number(height) * 304.8 : null;
  const basis =
    suggestion !== null && Math.abs(suggestion - level.height) < 1
      ? "floor-model"
      : "reviewer-entered";
  const sources = level.evidence.filter((e) =>
    /ceiling|height|plate|section/i.test(e.note),
  );
  const run = () => {
    try {
      const result = previewRoomTrusses(model, {
        levelId,
        zoneIds: chosen.map((z) => z.id),
        suggestedHeightMm: suggestion,
        overrides: Object.fromEntries(
          Object.entries(overrides)
            .filter(([, v]) => v.trim())
            .map(([id, v]) => [id, Number(v) * 304.8]),
        ),
        note,
        suggestedBasis: basis,
      });
      setPreview({ input: model, result });
      setMessage("");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };
  if (!rooms.length)
    return (
      <p role="status">
        {message ||
          "No more room zones to preview on this floor. Save changes to keep your model."}
      </p>
    );
  return (
    <section className="height-review" aria-label="Truss setup">
      <div className="truss-review-heading">
        <h3>Generate room trusses</h3>
        <span>{level.label}</span>
      </div>
      <p>
        Recorded heights · {rooms.length - missing - estimated} of{" "}
        {rooms.length} zones. {estimated} estimated · {missing} missing.
        {estimated > 0 &&
          " Estimated zones start unchecked. Check the drawing, then select a zone to use the estimate or enter a corrected height."}
      </p>
      <div className="truss-review-height">
        <div>
          <strong>1. Check the suggested ceiling height</strong>
          <p className="fineprint">
            The model height for this floor is {feetInches(level.height)}. Check
            that it matches the finished ceiling before using it for missing
            heights. Check garages and dropped ceilings separately. Rooms with
            an unknown ceiling type require a verified flat ceiling height.
          </p>
        </div>
        <label className="field">
          Suggested ceiling height · ft
          <input
            type="number"
            step="0.01"
            min="0.01"
            max="98.42"
            value={height}
            onChange={(e) => {
              setHeight(e.target.value);
              change();
            }}
          />
          <small>
            {Number(height) > 0
              ? feetInches(Number(height) * 304.8)
              : "Enter a height, or preview only rooms with detected heights."}
          </small>
        </label>
      </div>
      <details>
        <summary>Why are some heights missing? See drawing references</summary>
        <p>
          Room outlines come from floor plans. Ceiling heights usually come from
          sections or ceiling plans. A typical floor height may be readable
          without a reliable match to each room. “Suggested” means that match
          still needs your review. “Detected” is a height read from the
          drawings. “Estimated” is an inference that needs a separate check.
        </p>
        {sources.length ? (
          sources.map((e, i) => (
            <p className="fineprint" key={i}>
              <a
                href={`/api/plans/${encodeURIComponent(e.planId)}/source#page=${e.page}`}
                target="_blank"
                rel="noreferrer"
              >
                {e.sheet} · page {e.page} ↗
              </a>{" "}
              — {e.note}
            </p>
          ))
        ) : (
          <p className="fineprint">
            No separate ceiling-height citation was saved for this floor. Check
            the source drawings before using its height.
          </p>
        )}
      </details>
      <div className="truss-review-heading">
        <strong>2. Choose room zones</strong>
        <div className="actions">
          <button
            onClick={() => {
              setSelected(
                rooms
                  .filter((z) => !individualHeightNeeded(z, model))
                  .map((z) => z.id),
              );
              change();
            }}
          >
            Select suggested rooms
          </button>
          <button
            onClick={() => {
              setSelected([]);
              change();
            }}
          >
            Clear
          </button>
        </div>
      </div>
      <div className="truss-review-rooms">
        {rooms.map((z) => {
          const special = individualHeightNeeded(z, model),
            override = overrides[z.id],
            estimatedHeight = hasEstimatedHeight(z, model);
          const { heightMm: mm, origin: source } = roomHeight(
            model,
            z,
            suggestion,
            override?.trim() ? Number(override) * 304.8 : undefined,
            basis,
          );
          const peers =
            override && Number(override) > 0 && Number(override) <= 98.42
              ? matchingHeightParts(model, z).filter(
                  (p) => !overrides[p.id]?.trim(),
                )
              : [];
          const origin = {
            estimated: "Estimated",
            entered: "Entered",
            detected: "Detected",
            suggested: "Suggested",
            missing: "Needs a height",
          }[source];
          return (
            <div className="truss-review-room" key={z.id}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(z.id)}
                  onChange={(e) => {
                    setSelected((ids) =>
                      e.target.checked
                        ? [...ids, z.id]
                        : ids.filter((id) => id !== z.id),
                    );
                    change();
                  }}
                />
                <strong>{roomName(z.label)}</strong>
              </label>
              <span
                className={`height-origin ${origin === "Detected" ? "detected" : ""}`}
              >
                {origin}
                {mm !== null && Number.isFinite(mm) && mm > 0
                  ? ` · ${feetInches(mm)}`
                  : ""}
              </span>
              {z.coverageBand === "supported" && (
                <strong>
                  Only the supported part of the original array is included.
                </strong>
              )}
              {z.coverageBand === "remainder" && (
                <button type="button" onClick={() => onEdit(z.id)}>
                  Review uncovered edge
                </button>
              )}
              <span className="fineprint">
                Model · {feetInches(z.width)} × {feetInches(z.depth)}
              </span>
              {(z.printedClearMm?.width || z.printedClearMm?.depth) && (
                <span className="fineprint">
                  Drawing ·{" "}
                  {[
                    z.printedClearMm.width &&
                      "width " + feetInches(z.printedClearMm.width),
                    z.printedClearMm.depth &&
                      "depth " + feetInches(z.printedClearMm.depth),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {z.scaledClearMm && (
                <span className="fineprint">
                  Approx. from drawing ·{" "}
                  {[
                    z.scaledClearMm.width &&
                      "width " + feetInches(z.scaledClearMm.width),
                    z.scaledClearMm.depth &&
                      "depth " + feetInches(z.scaledClearMm.depth),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  . Check the printed size.
                </span>
              )}
              {z.evidence.length > 0 && (
                <details>
                  <summary>Check room drawings</summary>
                  {z.evidence.map((e, i) => (
                    <p className="fineprint" key={i}>
                      <a
                        href={`/api/plans/${encodeURIComponent(e.planId)}/source#page=${e.page}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {e.sheet} · page {e.page} ↗
                      </a>{" "}
                      {e.note}
                    </p>
                  ))}
                </details>
              )}
              {(z.heightUnresolved || estimatedHeight) && (
                <details open={(special && !estimatedHeight) || undefined}>
                  <summary>
                    {estimatedHeight
                      ? "Correct the estimate"
                      : special
                        ? "Enter a separate height"
                        : "Use a different height"}
                  </summary>
                  <label className="field">
                    {roomName(z.label)} ceiling height · ft
                    <input
                      type="number"
                      min="0.01"
                      max="98.42"
                      step="0.01"
                      value={override ?? ""}
                      placeholder={
                        estimatedHeight
                          ? feetInches(z.ceilingHeight)
                          : special
                            ? "Required for this room"
                            : "Use suggested height"
                      }
                      onChange={(e) => {
                        if (e.target.value && !selected.includes(z.id))
                          setSelected((ids) => [...ids, z.id]);
                        setOverrides((v) => ({ ...v, [z.id]: e.target.value }));
                        change();
                      }}
                    />
                  </label>
                  {peers.length > 0 && (
                    <div>
                      <p>
                        Check for ceiling drops or floor changes in{" "}
                        {peers.map((p) => roomName(p.label)).join(", ")}.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setOverrides((v) => ({
                            ...v,
                            ...Object.fromEntries(
                              peers.map((p) => [p.id, override]),
                            ),
                          }));
                          setSelected((ids) =>
                            Array.from(
                              new Set([
                                ...ids,
                                z.id,
                                ...peers.map((p) => p.id),
                              ]),
                            ),
                          );
                          change();
                        }}
                      >
                        Use my verified height for {peers.length} other{" "}
                        {peers.length === 1 ? "part" : "parts"} of this room
                      </button>
                    </div>
                  )}
                </details>
              )}
            </div>
          );
        })}
      </div>
      <details>
        <summary>Add a note (optional)</summary>
        <label className="field">
          Review note
          <input
            value={note}
            maxLength={1000}
            placeholder="Drawing reference or explanation"
            onChange={(e) => {
              setNote(e.target.value);
              change();
            }}
          />
        </label>
      </details>
      <div className="truss-review-primary">
        <button disabled={!chosen.length} onClick={run}>
          Preview trusses for {chosen.length}{" "}
          {chosen.length === 1 ? "zone" : "zones"}
        </button>
        <span className="fineprint">
          {chosen.length
            ? "Preview checks heights and wall support. Differences over 1 inch from printed dimensions need review."
            : "Select at least one zone above to continue."}
        </span>
      </div>
      {result && (
        <section className="truss-review-result" aria-label="Truss preview">
          <h4>
            {result.ready} of {result.rooms.length}{" "}
            {result.rooms.length === 1 ? "zone" : "zones"} ready
          </h4>
          <p>
            {result.trussCount} trusses · {result.memberCount} members ·{" "}
            {result.linearFeet.toFixed(2)} LF to add
          </p>
          {result.rooms.some(
            (r) =>
              r.status === "ready" &&
              rooms.some(
                (z) => z.id === r.id && z.coverageBand === "supported",
              ),
          ) && (
            <p>
              Partial coverage included. Uncovered edges stay editable and
              contribute no members or linear feet.
            </p>
          )}
          {result.ready > 0 && (
            <details>
              <summary>Review heights and fitted sizes</summary>
              <ul>
                {result.rooms
                  .filter((r) => r.status === "ready")
                  .map((r) => {
                    const fitted = result.model.trussZones!.find(
                      (z) => z.id === r.id,
                    )!;
                    return (
                      <li key={r.id}>
                        <strong>{r.name}</strong> · {feetInches(r.heightMm!)}{" "}
                        ceiling ({r.origin}) · {feetInches(fitted.width)} ×{" "}
                        {feetInches(fitted.depth)} fitted room.
                      </li>
                    );
                  })}
              </ul>
            </details>
          )}
          {result.rooms
            .filter((r) => r.status !== "ready")
            .map((r) => (
              <div className="truss-review-problem" key={r.id}>
                <strong>{r.name}</strong>
                <span>
                  {r.status === "height-needed"
                    ? "Enter a ceiling height above."
                    : r.message.startsWith(r.name + ": ")
                      ? r.message.slice(r.name.length + 2)
                      : r.message}
                </span>
                {r.status === "geometry-needed" && (
                  <button onClick={() => onEdit(r.id)}>Adjust this zone</button>
                )}
              </div>
            ))}
          <p className="fineprint">
            Adding accepts the displayed heights and room boundaries for this
            draft. Estimated and suggested heights stay labeled. Check all
            dimensions before engineering review.
          </p>
          <button
            disabled={!result.ready}
            onClick={() => {
              onChange(result.model);
              setPreview(null);
              setMessage(
                `Added trusses for ${result.ready} ${result.ready === 1 ? "zone" : "zones"}. Save changes to keep them.`,
              );
            }}
          >
            Add {result.ready} {result.ready === 1 ? "zone" : "zones"} to model
          </button>
          {!result.ready && (
            <p role="status">
              Nothing added. Resolve the items above, then preview again.
            </p>
          )}
        </section>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
