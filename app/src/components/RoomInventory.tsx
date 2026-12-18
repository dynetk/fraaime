"use client";
import { useState } from "react";
import type { BuildingModel } from "@/lib/model";
import { matchesRoom, reviewUnplacedRoom } from "@/lib/room-inventory";
import { feetInches } from "@/lib/truss-review";

export default function RoomInventory({
  model,
  onChange,
  onEdit,
}: {
  model: BuildingModel;
  onChange: (m: BuildingModel) => void;
  onEdit: (id: string) => void;
}) {
  const [missing, setMissing] = useState(false);
  const [message, setMessage] = useState("");
  const rooms = (model.roomMeasurements ?? []).map((room) => {
    const zones = model.trussZones?.filter((z) => matchesRoom(room, z)) ?? [];
    const excluded =
      room.ceilingType === "open" || room.ceilingType === "variable";
    return { room, zones, excluded, unplaced: !zones.length && !excluded };
  });
  if (!rooms.length) return null;
  const pending = rooms.filter((r) => r.unplaced).length;
  const measured = rooms.filter(
    ({ room: r }) => r.ceilingHeightMm !== null,
  ).length;
  const estimates = rooms.filter(({ room: r }) => r.heightEstimated).length;
  return (
    <details className="room-inventory">
      <summary>
        <strong>Room measurements</strong> · {rooms.length}{" "}
        {rooms.length === 1 ? "room" : "rooms"} · {measured}{" "}
        {measured === 1 ? "height" : "heights"} from drawings ({estimates}{" "}
        estimated) · {pending}{" "}
        {pending === 1 ? "needs an outline" : "need outlines"}
      </summary>
      <p>
        Check the source sheets here. A room needs a flat ceiling and a usable
        outline before you can preview trusses. Open spaces and varying ceilings
        are listed for reference.
      </p>
      {pending > 0 && (
        <label>
          <input
            type="checkbox"
            checked={missing}
            onChange={(e) => setMissing(e.target.checked)}
          />{" "}
          Only rooms needing outlines
        </label>
      )}
      <div role="status">{message}</div>
      {model.levels.map((level) => {
        const list = rooms.filter(
          (r) =>
            r.room.levelId === level.id && (!missing || !pending || r.unplaced),
        );
        return !list.length ? null : (
          <section key={level.id}>
            <h4>{level.label}</h4>
            {list.map(({ room: r, zones, excluded, unplaced }) => {
              const part = r.parts.length === 1 ? r.parts[0] : null;
              const refs = [
                ...r.evidence,
                ...r.heightEvidence,
                ...r.parts.flatMap((p) => p.evidence),
              ];
              return (
                <details key={r.roomId} className="inventory-entry">
                  <summary>
                    <strong>{r.label}</strong> ·{" "}
                    {excluded
                      ? r.ceilingType === "open"
                        ? "Open space"
                        : r.heightEvidence.length
                          ? "Varying ceiling · See local measurements"
                          : "Varying ceiling"
                      : r.correction
                        ? feetInches(r.correction.heightMm) + " reviewed"
                        : r.ceilingHeightMm
                          ? feetInches(r.ceilingHeightMm) +
                            (r.heightEstimated ? " estimated" : " detected")
                          : "Check height"}
                    {unplaced
                      ? " · Needs outline"
                      : zones.length
                        ? " · Outline available"
                        : ""}
                  </summary>
                  {r.ceilingType === "variable" &&
                    r.heightEvidence.length > 0 && (
                      <p>
                        Local heights apply to part of this room. Check the flat
                        area and any slopes or soffits separately before adding
                        trusses.
                      </p>
                    )}
                  {r.note && <p>{r.note}</p>}
                  {r.correction && (
                    <p>
                      Reviewer · {r.correction.note}{" "}
                      {r.ceilingHeightMm
                        ? " · Original reading " + feetInches(r.ceilingHeightMm)
                        : ""}
                    </p>
                  )}
                  {r.parts.map((p, i) =>
                    p.widthMm || p.depthMm ? (
                      <p key={i}>
                        {p.label || "Printed size"} ·{" "}
                        {p.widthMm ? feetInches(p.widthMm) : "Width unknown"} ×{" "}
                        {p.depthMm ? feetInches(p.depthMm) : "Depth unknown"}
                      </p>
                    ) : null,
                  )}
                  {[
                    ...new Map(
                      refs.map((e) => [
                        JSON.stringify([e.planId, e.page, e.note]),
                        e,
                      ]),
                    ).values(),
                  ].map((e, i) => (
                    <p key={i}>
                      <a
                        href={
                          "/api/plans/" +
                          encodeURIComponent(e.planId) +
                          "/source#page=" +
                          e.page
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        {e.sheet} · page {e.page} ↗
                      </a>{" "}
                      {e.note}
                    </p>
                  ))}
                  {zones.map((z) => (
                    <button key={z.id} onClick={() => onEdit(z.id)}>
                      Edit {z.label} ·{" "}
                      {z.heightUnresolved
                        ? "Check height"
                        : feetInches(z.ceilingHeight)}
                    </button>
                  ))}
                  {unplaced && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        const mm = (name: string) =>
                          Number(data.get(name)) * 304.8;
                        const place =
                          (
                            e.nativeEvent as SubmitEvent
                          ).submitter?.getAttribute("value") === "place";
                        try {
                          if (
                            place &&
                            ["x", "z", "width", "depth", "rotation"].some(
                              (field) => !data.get(field),
                            )
                          )
                            throw Error(
                              "Enter the center, dimensions and rotation.",
                            );
                          if (
                            place &&
                            [mm("width"), mm("depth")].some(
                              (v) => v < 100 || v > 100000,
                            )
                          )
                            throw Error("Check the room width and depth.");
                          const id = place ? crypto.randomUUID() : "";
                          const next = reviewUnplacedRoom(
                            model,
                            r,
                            {
                              heightMm: mm("height"),
                              note: String(data.get("note")),
                            },
                            place
                              ? {
                                  id,
                                  center: [mm("x"), mm("z")],
                                  width: mm("width"),
                                  depth: mm("depth"),
                                  rotation: Number(data.get("rotation")),
                                }
                              : undefined,
                          );
                          onChange(next);
                          setMessage(
                            r.label +
                              (place
                                ? " is ready for boundary review."
                                : " height updated. Save the revision to keep this change."),
                          );
                          if (place) {
                            setMissing(false);
                            onEdit(id);
                          }
                        } catch (err) {
                          setMessage(
                            err instanceof Error ? err.message : String(err),
                          );
                        }
                      }}
                    >
                      <div className="inventory-fields">
                        <label className="field">
                          Verified flat ceiling · ft
                          <input
                            name="height"
                            type="number"
                            step="any"
                            min="0.01"
                            max={30000 / 304.8}
                            defaultValue={
                              r.correction ? r.correction.heightMm / 304.8 : ""
                            }
                            required
                          />
                        </label>
                        <label className="field">
                          Sheet and review note
                          <input
                            name="note"
                            maxLength={1000}
                            required
                            defaultValue={r.correction?.note}
                          />
                        </label>
                      </div>
                      <button type="submit" value="height">
                        Update height only
                      </button>
                      <details>
                        <summary>Place a rectangular outline</summary>
                        <p>
                          Enter the inside dimensions and center in model
                          coordinates. For irregular rooms, use Advanced editing
                          to add separate zones. Check each span against real
                          walls.
                        </p>
                        <div className="inventory-fields">
                          {["x", "z", "width", "depth", "rotation"].map(
                            (name, i) => (
                              <label className="field" key={name}>
                                {
                                  [
                                    "Center X · ft",
                                    "Center Z · ft",
                                    "Width · ft",
                                    "Depth · ft",
                                    "Rotation · degrees",
                                  ][i]
                                }
                                <input
                                  type="number"
                                  name={name}
                                  step="any"
                                  defaultValue={
                                    i === 4
                                      ? 0
                                      : i === 2 && part?.widthMm
                                        ? part.widthMm / 304.8
                                        : i === 3 && part?.depthMm
                                          ? part.depthMm / 304.8
                                          : ""
                                  }
                                />
                              </label>
                            ),
                          )}
                        </div>
                        <button type="submit" value="place">
                          Add outline for review
                        </button>
                      </details>
                    </form>
                  )}
                </details>
              );
            })}
          </section>
        );
      })}
    </details>
  );
}
