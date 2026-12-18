import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PlanProcessing from "../src/components/PlanProcessing";
import {
  processingAttempts,
  completedDraft,
  importStep,
  type ProcessingJob,
} from "../src/lib/processing-jobs";
const job = (
  id: string,
  state = "needs_selection",
  day = 1,
): ProcessingJob => ({
  id,
  plan_id: "plan",
  state,
  phase: `Phase ${id}`,
  error: null,
  pages: [1, 2],
  completed_pages: [],
  spend: "0",
  created_at: `2026-11-${String(day).padStart(2, "0")}T12:00:00Z`,
});
const render = (jobs: ProcessingJob[], indexing = false) =>
  renderToStaticMarkup(
    createElement(PlanProcessing, {
      jobs,
      planId: "plan",
      busy: false,
      indexing,
      onRun: () => {},
      onNew: () => {},
      onCancel: () => {},
    }),
  );
test("duplicate ready records show one action and collapsed read-only history", () => {
  const html = render([job("older"), job("newer", "needs_selection", 2)]);
  assert.equal((html.match(/>Process selected sheets</g) || []).length, 1);
  assert.match(html, /Processing history \(1 earlier attempt\)/);
  assert.match(html, /<details class="processing-history">/);
  assert(html.indexOf("Phase newer") < html.indexOf("Phase older"));
  assert.doesNotMatch(html.split("<details")[1], /<button/);
});
test("newest attempt is scoped by PDF without mutating server records", () => {
  const jobs = [
    job("old"),
    { ...job("other", "extracting", 3), plan_id: "other" },
    job("new", "needs_selection", 2),
  ];
  assert.deepEqual(
    processingAttempts(jobs, "plan").map((j) => j.id),
    ["new", "old"],
  );
  assert.equal(jobs[0].id, "old");
  assert.equal(render([]), "");
  assert.doesNotMatch(render([job("only")]), /Processing history/);
});
test("latest failed attempt keeps retry controls and prior errors and costs remain readable", () => {
  const html = render([
    { ...job("old", "failed"), error: "Preparation failed", spend: "0.25" },
    job("new", "failed", 2),
  ]);
  assert.equal((html.match(/>Resume processing</g) || []).length, 1);
  assert.equal((html.match(/>Start separate extraction</g) || []).length, 1);
  assert.match(html, /Preparation failed/);
  assert.match(html, /\$0.250/);
});
test("older active attempt is visible and cancellable while new extraction stays disabled", () => {
  const html = render([
    job("old", "extracting"),
    job("new", "needs_selection", 2),
  ]);
  assert.match(html, /<details class="processing-history" open="">/);
  assert.match(html, /<button disabled="">Process selected sheets/);
  assert.match(html, />Cancel earlier attempt</);
  assert.doesNotMatch(
    html.split("<details")[1],
    /Resume processing|Process selected sheets/,
  );
});
test("latest active job retains cancel; indexing disables a fresh run", () => {
  assert.match(render([job("active", "preparing")]), />Cancel</);
  assert.doesNotMatch(
    render([job("active", "extracting")]),
    />Resume processing</,
  );
  assert.match(
    render([job("new")], true),
    /<button disabled="">Process selected sheets/,
  );
});

test("only a new final draft paired with its completed job can open automatically", () => {
  const revision = { id: "r2", kind: "ai", job_id: "job" };
  const done = job("job", "needs_review");
  const known = new Set(["r1"]);
  assert.equal(completedDraft([revision], [done], known), "r2");
  for (const state of [
    "failed",
    "cancelled",
    "extracting",
    "needs_selection",
  ]) {
    assert.equal(
      completedDraft([revision], [job("job", state)], known),
      undefined,
    );
  }
  for (const kind of ["human", "ai_partial"]) {
    assert.equal(
      completedDraft([{ ...revision, kind }, revision], [done], known),
      undefined,
    );
  }
  assert.equal(
    completedDraft([revision], [job("other", "needs_review")], known),
    undefined,
  );
  assert.equal(completedDraft([revision], [done], new Set(["r2"])), undefined);
});
test("a full page counter does not imply a finished model", () => {
  const processing = { ...job("a", "extracting"), completed_pages: [1, 2] };
  assert.equal(importStep(job("a", "preparing")), 1);
  assert.equal(importStep(job("a", "needs_selection")), 2);
  assert.equal(importStep(processing), 3);
  assert.equal(importStep({ ...processing, phase: "Validating model" }), 4);
  assert.equal(importStep(job("a", "needs_review")), 5);
  assert.equal(importStep(job("a", "failed")), -1);
});
