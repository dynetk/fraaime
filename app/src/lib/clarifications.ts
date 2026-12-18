import { z } from "zod";
import { audit, uid, type Database, type Queryable } from "./db";
import { HttpError, permitted, type Actor } from "./access";

const message = z.string().trim().min(1).max(800);
const request = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ask"),
    revisionId: z.string().min(1),
    text: message,
  }),
  z.object({
    action: z.literal("answer"),
    id: z.string().min(1),
    text: message,
  }),
  z.object({ action: z.literal("close"), id: z.string().min(1) }),
]);
export type Question = {
  id: string;
  revisionId: string;
  text: string;
  answer?: string;
  closed: boolean;
};

// Rebuild the thread from immutable project events. Even an answered question
// leaves the model and all estimator decisions untouched.
export async function questions(db: Queryable, projectId: string) {
  const { rows } = await db.query<{
    detail: { id: string; action: string; text: string; revisionId: string };
  }>(
    "SELECT detail FROM audit WHERE project_id=$1 AND action='review.question' ORDER BY created_at,id",
    [projectId],
  );
  const answers = new Map<string, string>(),
    closed = new Set<string>();
  for (const { detail: d } of rows) {
    if (d.action === "answer") answers.set(d.id, d.text);
    if (d.action === "close") closed.add(d.id);
  }
  return rows.flatMap(({ detail: d }) =>
    d.action === "ask"
      ? [
          {
            id: d.id,
            text: d.text,
            revisionId: d.revisionId,
            answer: answers.get(d.id),
            closed: closed.has(d.id),
          },
        ]
      : [],
  );
}

export async function clarify(
  db: Database,
  projectId: string,
  user: Actor,
  input: unknown,
) {
  const b = request.parse(input);
  return db.transaction(async (tx) => {
    const {
      rows: [p],
    } = await tx.query<{ owner_email: string; membership: string | null }>(
      "SELECT owner_email,(SELECT role FROM memberships WHERE project_id=$1 AND email=$2) AS membership FROM projects WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
      [projectId, user.email],
    );
    if (!p || !permitted(user, p.owner_email, p.membership, "read"))
      throw new HttpError(404, "Project unavailable.");
    const reviewer = permitted(user, p.owner_email, p.membership, "review");
    if (reviewer === (b.action === "answer"))
      throw new HttpError(
        403,
        "Only estimators can ask or close questions. Only customers can answer.",
      );
    const existing = await questions(tx, projectId);
    if (b.action === "ask") {
      if (
        !(
          await tx.query(
            "SELECT id FROM revisions WHERE project_id=$1 AND id=$2",
            [projectId, b.revisionId],
          )
        ).rows.length
      )
        throw new HttpError(404, "Save the model first.");
      if (existing.some((q) => !q.closed && q.text === b.text))
        throw new HttpError(409, "This question is already open.");
    } else {
      const q = existing.find((q) => q.id === b.id);
      if (!q || q.closed || (b.action === "answer" && q.answer))
        throw new HttpError(409, "This question is no longer available.");
    }
    await audit(
      tx,
      user.email,
      "review.question",
      projectId,
      b.action === "ask" ? { ...b, id: uid() } : b,
    );
    return { ok: true };
  });
}
