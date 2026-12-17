"use client";
import { useMemo } from "react";
import {
  canRecordDecision,
  type modelFindings,
  type FindingGroup,
} from "@/lib/model-findings";
import type { BuildingModel } from "@/lib/model";
import {
  applyRoomFits,
  printedDimension,
  roomFits,
} from "@/lib/room-dimensions";
import { openingDiagnostics } from "@/lib/opening-diagnostics";
import { roomName } from "@/lib/truss-review";
import TrussHeightReview from "./TrussHeightReview";

export default function ModelFindings({
  model,
  review,
  onResolve,
  onInspect,
  onReopen,
  onSchedule,
  onChange,
  onError,
}: {
  model: BuildingModel;
  review: ReturnType<typeof modelFindings>;
  onResolve: (key: string, ids: string[]) => void;
  onInspect: (id: string) => void;
  onReopen: (index: number) => void;
  onSchedule: () => void;
  onChange: (model: BuildingModel) => void;
  onError: (message: string) => void;
}) {
  const fits = useMemo(() => roomFits(model), [model]);
  const { coverage, actions } = review;
  const diagnostics = useMemo(
    () => openingDiagnostics(model, coverage),
    [model, coverage],
  );
  const elementIds = new Set(
    [
      ...model.levels,
      ...model.walls,
      ...model.openings,
      ...model.roofs,
      ...model.components,
      ...(model.trussZones ?? []),
    ].map((e) => e.id),
  );

  const notes = actions.reduce((n, g) => n + g.issues.length, 0);
  const renderTask = (group: FindingGroup) => {
    const rooms =
      model.trussZones?.filter((z) => z.levelId === group.levelId) ?? [];
    const evidence = group.issues.filter(
      (i) =>
        i.id !== "live-schedule-wall" &&
        !(
          group.levelId &&
          i.id.startsWith("validation-") &&
          rooms.some(
            (z) =>
              z.id === i.elementId && !z.members && z.kind !== "slab-on-grade",
          )
        ),
    );
    return (
      <details className="review-task" key={group.key}>
        <summary>
          {group.issues.some((i) => i.severity === "error") && (
            <strong>Needs correction · </strong>
          )}
          {group.title}
          <small>
            {" · "}
            {group.issues.length}{" "}
            {group.issues.length === 1 ? "record" : "records"}
          </small>
        </summary>
        {group.key === "task:wall-openings" && (
          <>
            <p>
              {coverage.missing} scheduled wall openings lack valid placements.
              Select a proposed wall to inspect the fit.
            </p>
            {diagnostics.map((g) => (
              <p key={g.kind + g.tag}>
                <strong>
                  {g.tag}
                  {g.missing > 1 ? " × " + g.missing : ""}
                </strong>{" "}
                · {g.reason}
                {g.width ? " · " + Math.round(g.width) + " mm wide" : ""}{" "}
                {g.wallId && (
                  <button onClick={() => onInspect(g.wallId!)}>
                    Inspect proposed wall
                  </button>
                )}
              </p>
            ))}
            <button onClick={onSchedule}>View opening schedule</button>
          </>
        )}
        {group.key === "task:uncertain-openings" && (
          <p>
            Quantities remain unverified for {coverage.uncertain.join(", ")}.
            Only known quantities contribute to the missing placement count.
          </p>
        )}
        {group.key === "task:skylights" && (
          <p>
            Check the roof separately for {coverage.roof.join(", ")}. The wall
            schedule cannot verify skylight cuts.
          </p>
        )}
        {group.levelId && (
          <>
            <p>
              {rooms.filter((z) => !z.confirmed).length} unconfirmed rooms ·{" "}
              {
                rooms.filter((z) => z.heightUnresolved || z.ceilingHeight <= 0)
                  .length
              }{" "}
              missing heights. Correct any printed dimension conflicts before
              adding trusses.
            </p>
            {rooms.map((z) => {
              const dimensions = group.issues
                .filter((i) => i.elementId === z.id)
                .map(printedDimension)
                .filter((d) => d !== undefined);
              const fit = fits.get(z.id);
              return (
                dimensions.length > 0 && (
                  <p key={z.id}>
                    <strong>{roomName(z.label)}</strong> ·{" "}
                    {dimensions
                      .map(
                        (d) =>
                          d.axis +
                          " " +
                          Math.round(z[d.axis]) +
                          " mm, printed ≈ " +
                          Math.round(d.target) +
                          " mm" +
                          (fit
                            ? " · between wall faces " +
                              Math.round(fit[d.axis]) +
                              " mm"
                            : ""),
                      )
                      .join(" / ")}{" "}
                    {fit && (
                      <button
                        onClick={() =>
                          onChange(applyRoomFits(model, new Set([z.id])))
                        }
                      >
                        Fit outline to walls
                      </button>
                    )}{" "}
                    <button onClick={() => onInspect(z.id)}>
                      Inspect room
                    </button>
                  </p>
                )
              );
            })}
            {rooms.some(
              (z) => !z.confirmed && !z.members && z.kind !== "slab-on-grade",
            ) && (
              <TrussHeightReview
                model={model}
                levelId={group.levelId}
                onChange={onChange}
                onError={onError}
                onEdit={onInspect}
              />
            )}
          </>
        )}
        {evidence.length > 0 && (
          <details open={evidence.length === 1 || undefined}>
            <summary>
              Supporting checks and source notes ({evidence.length})
            </summary>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const ids = new FormData(event.currentTarget)
                  .getAll("note")
                  .map(String);
                if (ids.length) onResolve(group.key, ids);
              }}
            >
              {group.issues.length > 1 && (
                <p className="fineprint">
                  Select only the notes you have checked and record a decision
                  for those notes together. Live checks update when the model
                  changes.
                </p>
              )}
              {evidence.map((i, n) => {
                const editable = canRecordDecision(model, i);
                return (
                  <div className="review-note" key={i.id + "-" + n}>
                    <label>
                      {editable && (
                        <input type="checkbox" name="note" value={i.id} />
                      )}{" "}
                      {i.message}
                    </label>{" "}
                    {i.elementId && elementIds.has(i.elementId) && (
                      <button
                        type="button"
                        onClick={() => onInspect(i.elementId!)}
                      >
                        Inspect element
                      </button>
                    )}
                  </div>
                );
              })}
              <button className="review-selected" type="submit">
                Record decision for selected notes
              </button>
            </form>
          </details>
        )}
      </details>
    );
  };
  return (
    <>
      <h3>{actions.length} review tasks</h3>
      <p>
        {coverage.missing} missing scheduled wall openings ·{" "}
        {review.missingRoomHeights} missing room heights ·{" "}
        {review.unconfirmedRooms} unconfirmed rooms.
      </p>
      {coverage.roof.length + coverage.site.length + coverage.enclosure.length >
        0 && (
        <p>
          Separate from wall cuts · {coverage.roof.length} skylight rows,{" "}
          {coverage.site.length} site gate rows and {coverage.enclosure.length}{" "}
          shower enclosure rows.
        </p>
      )}
      {!!coverage.uncertain.length && (
        <p>
          {coverage.uncertain.length} schedule tags need quantity or scope
          checks. Missing placements above cover known quantities only.
        </p>
      )}
      <p className="fineprint">
        {notes} supporting checks and notes · {review.observations.length}{" "}
        withheld elements. Automatic checks do not confer engineering approval.
      </p>
      {actions.map(renderTask)}
      {!!review.assumptions.length && (
        <details className="review-task">
          <summary>Modeling assumptions ({review.assumptions.length})</summary>
          {review.assumptions.map((g) => (
            <p key={g.key}>
              {g.title} ({g.issues.length})
            </p>
          ))}
        </details>
      )}
      <details className="review-task">
        <summary>Full finding history ({model.issues.length})</summary>
        {review.records.slice(0, model.issues.length).map((i, n) => (
          <div className="review-note" key={i.id + "-" + n}>
            <b>
              {i.resolved ? "Reviewed" : (i.finding?.kind ?? i.severity)} ·{" "}
              {i.finding?.code}
            </b>
            <p>{i.message}</p>
            <p>{i.resolution}</p>
            {i.resolved && (
              <button onClick={() => onReopen(n)}>Reopen finding</button>
            )}
          </div>
        ))}
      </details>
    </>
  );
}
