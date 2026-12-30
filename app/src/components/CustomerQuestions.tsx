import type { Question } from "@/lib/clarifications";
export default function CustomerQuestions({
  questions,
  canReview,
  busy,
  revision,
  onAction,
  readOnly = false,
}: {
  readOnly?: boolean;
  questions: Question[];
  canReview: boolean;
  busy: boolean;
  revision: string | null;
  onAction: (action: "ask" | "answer" | "close", id?: string) => void;
}) {
  const open = questions.filter((q) => !q.closed);
  const closed = questions.filter((q) => q.closed);
  const thread = (q: Question) => (
    <div className="review-note" key={q.id}>
      <strong>{q.text}</strong>
      <p>
        {q.answer ? "Answer · " + q.answer : ""}{" "}
        {q.revisionId !== revision ? "From another revision." : ""}
      </p>
      {!readOnly &&
        !q.closed &&
        (canReview ? (
          <button disabled={busy} onClick={() => onAction("close", q.id)}>
            Close question
          </button>
        ) : q.answer ? (
          <small>Sent for estimator review</small>
        ) : (
          <button disabled={busy} onClick={() => onAction("answer", q.id)}>
            Answer question
          </button>
        ))}
    </div>
  );
  return (
    <section>
      <h3>
        {readOnly
          ? "Customer questions"
          : canReview
            ? "3 · Customer clarification"
            : "Questions for you"}{" "}
        · {open.length} open
      </h3>
      <p>
        {readOnly
          ? "The owner and project editors can respond to questions."
          : canReview
            ? "Ask only about decisions the drawings leave to the customer. Questions and replies are shared with project members here. Closing a question leaves model checks open."
            : open.some((q) => !q.answer)
              ? "Your estimator needs your input. Replies are shared with project members."
              : "You’re all caught up. Your estimator handles drawing and framing checks."}
      </p>
      {canReview && (
        <button disabled={busy || !revision} onClick={() => onAction("ask")}>
          Ask customer
        </button>
      )}
      {open.map(thread)}
      {closed.length > 0 && (
        <details>
          <summary>Closed questions ({closed.length})</summary>
          {closed.map(thread)}
        </details>
      )}
    </section>
  );
}
