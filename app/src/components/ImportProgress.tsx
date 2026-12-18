"use client";
import { useEffect, useState } from "react";
import {
  isProcessing,
  importStep,
  type ProcessingJob,
} from "@/lib/processing-jobs";

const steps = [
  "Upload",
  "Read PDF",
  "Choose sheets",
  "Build model",
  "Validate",
  "Ready",
];
const duration = (seconds: number) => {
  const t = Math.max(0, Math.floor(seconds));
  return t < 60 ? t + "s" : Math.floor(t / 60) + "m " + (t % 60) + "s";
};

function Activity({ job }: { job: ProcessingJob }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const age = job.updated_at ? (now - Date.parse(job.updated_at)) / 1000 : null;
  return (
    <div className="import-time">
      Attempt started {duration((now - Date.parse(job.created_at)) / 1000)} ago
      {age !== null && <> · Last progress {duration(age)} ago</>}
      {age !== null && age >= 180 && (
        <p>
          This stage has had no new updates for over three minutes. Large
          drawings can take longer. We’ll keep checking automatically. You can
          leave and return without starting another run.
        </p>
      )}
    </div>
  );
}

export default function ImportProgress({
  jobs,
  plans,
  offline,
  checkedAt,
  pending,
  protectedView,
  openDraft,
  onSheets,
  onRetry,
  busy,
  loadingFailed,
}: {
  jobs: ProcessingJob[];
  plans: { id: string; filename: string }[];
  offline: boolean;
  checkedAt: number;
  pending: string | null;
  protectedView: string;
  openDraft: () => void;
  onSheets: (plan: string) => void;
  onRetry: () => void;
  busy: boolean;
  loadingFailed: boolean;
}) {
  const active = jobs.filter(isProcessing);
  const latest = [...jobs].sort(
    (a, b) =>
      Date.parse(b.updated_at ?? b.created_at) -
      Date.parse(a.updated_at ?? a.created_at),
  )[0];
  const display = active.length
    ? active
    : latest &&
        ["needs_selection", "failed", "cancelled"].includes(latest.state)
      ? [latest]
      : [];
  return (
    <>
      {offline && (
        <div className="import-progress" role="status">
          <strong>Can’t refresh processing status</strong>
          <p>
            Showing the last known state. Retrying automatically. No need to
            resubmit.
          </p>
          <button onClick={onRetry}>Check again</button>
        </div>
      )}
      {pending && (
        <div className="import-progress ready" role="status">
          <strong>3D draft ready</strong>{" "}
          {loadingFailed
            ? "The draft couldn’t be opened. It’s saved and ready to retry."
            : protectedView || "Opening the model…"}
          {(protectedView || loadingFailed) && (
            <button disabled={busy} onClick={openDraft}>
              Open new draft
            </button>
          )}
        </div>
      )}
      {display.map((job) => {
        const index = importStep(job);
        const running = isProcessing(job);
        return (
          <section
            className="import-progress"
            key={job.id}
            aria-label="PDF import"
          >
            <div className="import-heading">
              <div role="status">
                <strong>
                  {running && <span className="import-dot" />}
                  {index === 2
                    ? "Sheets ready for selection"
                    : job.state === "failed"
                      ? "Processing stopped"
                      : job.state === "cancelled"
                        ? "Processing cancelled"
                        : job.phase}
                </strong>
                <small>
                  {plans.find((p) => p.id === job.plan_id)?.filename}
                </small>
              </div>
              <button onClick={() => onSheets(job.plan_id)}>
                {index === 2
                  ? "Review selected sheets"
                  : running
                    ? "View processing"
                    : "View attempt"}
              </button>
            </div>
            {index >= 0 && (
              <ol aria-label="Import stages">
                {steps.map((name, i) => (
                  <li
                    key={name}
                    className={i < index ? "done" : ""}
                    aria-current={i === index ? "step" : undefined}
                  >
                    {i < index ? "✓ " : ""}
                    {name}
                  </li>
                ))}
              </ol>
            )}
            {running && (
              <>
                <Activity job={job} />
                <div className="fineprint">
                  {job.pages.length > 0 && job.state === "extracting" && (
                    <>
                      {job.completed_pages.length} of {job.pages.length} sheets
                      read ·{" "}
                    </>
                  )}
                  {!offline && checkedAt > 0 && (
                    <>
                      Status checked at{" "}
                      {new Date(checkedAt).toLocaleTimeString()} ·{" "}
                    </>
                  )}
                  {index === 1
                    ? "Choose sheets when reading finishes."
                    : "Processing continues in the background. The draft opens automatically from Source sheets or 3D model when your work is saved."}
                </div>
              </>
            )}
            {index === 2 && (
              <p>
                Check the suggested drawings and choose{" "}
                <b>Process selected sheets</b> to start the 3D model.
              </p>
            )}
            {job.error && <p className="error-text">{job.error}</p>}
          </section>
        );
      })}
    </>
  );
}
