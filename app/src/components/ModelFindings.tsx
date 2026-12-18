"use client";
import { useMemo, useState } from "react";
import {
  decisionNotes,
  sharedNotes,
  reviewPriority,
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
  onResolve: Resolve;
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

  const corrections = actions.filter((g) => reviewPriority(g) === 0);
  const confirmations = actions.filter((g) => reviewPriority(g) !== 0);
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
          {group.title}
          <small>
            {" · "}
            {group.issues.length}{" "}
            {group.issues.length === 1 ? "check" : "checks"}
            {reviewPriority(group) === 1 && " · Framing & estimate"}
            {reviewPriority(group) === 2 && " · Trusses & roof"}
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
          <Evidence
            key={JSON.stringify(evidence.map((i) => [i.id, i.message]))}
            model={model}
            group={group}
            evidence={evidence}
            elementIds={elementIds}
            onInspect={onInspect}
            onResolve={onResolve}
          />
        )}
      </details>
    );
  };
  return (
    <>
      <h3>{actions.length} open review groups</h3>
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
      {corrections.length > 0 && (
        <>
          <h3 className="review-band correction">
            Needs correction · {corrections.length}
          </h3>
          <p>
            Start here. Missing elements and conflicting dimensions can change
            quantities. Check each against the drawings.
          </p>
          {corrections.map(renderTask)}
        </>
      )}
      {confirmations.length > 0 && (
        <>
          <h3 className="review-band">
            Needs confirmation · {confirmations.length}
          </h3>
          <p>
            Framing and estimate checks come first. Expand a group to confirm
            related notes with a shared source.
          </p>
          {confirmations.map(renderTask)}
        </>
      )}
      <h3 className="review-band info">Information</h3>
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

type Resolve = (key: string, ids: string[], reason: string) => void;
function Evidence({
  model,
  group,
  evidence,
  elementIds,
  onInspect,
  onResolve,
}: {
  model: BuildingModel;
  group: FindingGroup;
  evidence: FindingGroup["issues"];
  elementIds: Set<string>;
  onInspect: (id: string) => void;
  onResolve: Resolve;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const eligible = decisionNotes(model, group);
  const shared = sharedNotes(model, group).filter((i) => evidence.includes(i));
  const all = [...new Set(shared.map((i) => i.id))];
  const separate = selected.some((id) => !all.includes(id));
  const hasCommonSource =
    /^task:(estimated-heights|provisional-sills|wall-profiles|wall-fits|skylights|datum|trace|rough)/.test(
      group.key,
    );
  return (
    <div className="review-evidence">
      {eligible.length > 0 && (
        <p className="fineprint">
          {all.length > 1
            ? "Select only notes verified against the same source."
            : "Check individual notes against the drawings."}{" "}
          Confirming notes records your decision. Geometry and truss approvals
          stay unchanged.
        </p>
      )}
      {hasCommonSource && all.length > 1 && (
        <button
          type="button"
          disabled={separate}
          onClick={() => setSelected(all)}
        >
          Select all {all.length} related warnings
        </button>
      )}
      {selected.length > 0 && (
        <button type="button" onClick={() => setSelected([])}>
          Clear selection
        </button>
      )}
      {evidence.map((i, n) => {
        const checked = selected.includes(i.id);
        const single = !shared.includes(i);
        return (
          <div className="review-note" key={i.id + "-" + n}>
            <label>
              {eligible.includes(i) ? (
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={
                    !checked && selected.length > 0 && (single || separate)
                  }
                  onChange={() =>
                    setSelected(
                      checked
                        ? selected.filter((id) => id !== i.id)
                        : [...selected, i.id],
                    )
                  }
                />
              ) : (
                <strong>Model check · </strong>
              )}{" "}
              {i.message}
            </label>{" "}
            {i.elementId && elementIds.has(i.elementId) && (
              <button type="button" onClick={() => onInspect(i.elementId!)}>
                Inspect element
              </button>
            )}
          </div>
        );
      })}
      {selected.length > 0 && (
        <form
          className="review-confirm"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) onResolve(group.key, selected, note.trim());
          }}
        >
          <label>
            Source or review decision
            <input
              required
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Sheet, detail and what you verified"
            />
          </label>
          <button className="primary" disabled={!note.trim()}>
            Confirm {selected.length} {selected.length === 1 ? "note" : "notes"}
          </button>
          <span className="fineprint">Save changes to keep this decision.</span>
        </form>
      )}
    </div>
  );
}
