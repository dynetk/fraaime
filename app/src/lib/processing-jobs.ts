export type ProcessingJob = {
  id: string;
  plan_id: string;
  state: string;
  phase: string;
  error: string | null;
  pages: number[];
  completed_pages: number[];
  spend: string;
  created_at: string;
  updated_at?: string;
};
export const isProcessing = (job: ProcessingJob) =>
  ["preparing", "extracting"].includes(job.state);
/** Never mutate the server response; equal timestamps retain its existing order. */
export function processingAttempts(jobs: ProcessingJob[], planId: string) {
  return jobs
    .filter((job) => job.plan_id === planId)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

type Revision = { id: string; kind: string; job_id?: string | null };

// A failed run may save an ai_partial checkpoint. Only open the final
// candidate for a successful job, never a checkpoint or another user's edit.
export function completedDraft(
  revisions: Revision[],
  jobs: ProcessingJob[],
  known: Set<string>,
) {
  const latest = revisions[0];
  if (latest?.kind !== "ai" || known.has(latest.id)) return;
  return jobs.some((j) => j.id === latest.job_id && j.state === "needs_review")
    ? latest.id
    : undefined;
}

export function importStep(job: ProcessingJob) {
  switch (job.state) {
    case "preparing":
      return 1;
    case "needs_selection":
      return 2;
    case "extracting":
      return /validating/i.test(job.phase) ? 4 : 3;
    case "needs_review":
      return 5;
    default:
      return -1;
  }
}
