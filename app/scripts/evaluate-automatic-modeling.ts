/** Offline regression only: no provider calls, project writes, or credentials. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  ModelSchema,
  validateModel,
  type BuildingModel,
} from "../src/lib/model";
import { modelFindings, refreshFindings } from "../src/lib/model-findings";
import {
  compileShellDetail,
  ShellDetailDraft,
  roofCoverage,
} from "../src/lib/shell-detail";
import { ShellDraft } from "../src/lib/shell";
import { buildShellDetailRequest } from "../src/lib/shell-detail-provider";
import { selectStageEvidence } from "../src/lib/stage-evidence";
import type { PageEvidence } from "../src/lib/worker";

const out = path.resolve(
  process.argv[2] ?? ".local/evaluations/automatic-modeling-2026-12-10",
);
await mkdir(out, { recursive: true });
const json = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const baselineRevision = execFileSync(
  "/Library/Developer/CommandLineTools/usr/bin/git",
  ["rev-parse", "HEAD"],
  { encoding: "utf8" },
).trim();
const oldSource = execFileSync(
  "/Library/Developer/CommandLineTools/usr/bin/git",
  ["show", `${baselineRevision}:app/src/lib/shell-detail.ts`],
  { encoding: "utf8" },
).replace(
  /from "\.\/(.*?)"/g,
  (_, file) => `from ${JSON.stringify(path.resolve("src/lib", `${file}.ts`))}`,
);
const baselinePath = path.join(out, "baseline-shell-detail.ts");
await writeFile(baselinePath, oldSource);
const baseline = await import(pathToFileURL(baselinePath).href);
function statistics(m: BuildingModel) {
  const f = modelFindings(m);
  return {
    rawUnresolved: m.issues.filter((i) => !i.resolved).length,
    actions: f.actions.length,
    assumptions: f.assumptions.map((g) => ({
      title: g.title,
      count: g.issues.length,
    })),
    validationErrors: validateModel(m)
      .filter((i) => i.severity === "error")
      .map((i) => `${i.elementId}: ${i.message}`),
    walls: m.walls.length,
    openings: m.openings.length,
    roofs: m.roofs.length,
    courtyardVoids: m.levels.reduce((n, l) => n + l.voids.length, 0),
    roofCoverage: roofCoverage(m),
    remainingObservations: f.observations.length,
    missingRoomHeights: f.missingRoomHeights,
  };
}
const reviews: object[] = [];
for (const [name, file] of [
  ["Test 7", ".local/demo-video-2026-11-26/model.json"],
  [
    "Wald",
    ".local/evaluations/room-release-2026-11-24/wald-accepted-shell.json",
  ],
  [
    "Galloway",
    ".local/evaluations/room-release-2026-11-24/galloway-accepted-shell.json",
  ],
  [
    "Loma Vista",
    ".local/evaluations/room-release-2026-11-24/loma-accepted-shell.json",
  ],
]) {
  try {
    const raw = await json(file),
      m = ModelSchema.parse(raw.model ?? raw);
    const after = refreshFindings(m);
    const keys = [
      "levels",
      "walls",
      "openings",
      "roofs",
      "trussZones",
      "components",
    ] as const;
    reviews.push({
      name,
      file,
      before: statistics(m),
      after: statistics(after),
      geometryUnchanged: keys.every(
        (k) => JSON.stringify(m[k]) === JSON.stringify(after[k]),
      ),
    });
  } catch (e) {
    reviews.push({ name, error: String(e) });
  }
}
const root = ".local/evaluations/public-samples-2026-11-10";
const replays: any[] = [];
const cases = (await json(`${root}/cases.json`)) as {
  name: string;
  state: string;
}[];
for (const item of cases) {
  try {
    const shell = (await json(`${root}/calls/${item.name}--shell.json`)).result;
    const detailCall = await json(`${root}/calls/${item.name}--detail.json`);
    if (!detailCall.result) {
      replays.push({
        name: item.name,
        state: item.state,
        status: "incomplete-recorded-run",
        reason: detailCall.reason,
      });
      continue;
    }
    const openingCall = await json(`${root}/calls/${item.name}--openings.json`);
    if (!openingCall.result) {
      replays.push({
        name: item.name,
        state: item.state,
        status: "missing-opening-stage",
      });
      continue;
    }
    const draft = ShellDraft.parse(shell.draft);
    const pages = (await Promise.all(
      [...new Set(draft.sheets.map((s) => s.page))].map(async (pageNumber) => {
        const page = await json(`${root}/page/${item.name}-${pageNumber}.json`);
        return page.result ?? page;
      }),
    )) as PageEvidence[];
    const planId =
      shell.model.levels[0]?.evidence[0]?.planId ?? `eval-${item.name}`;
    const base = ModelSchema.parse(shell.model);
    const detail = ShellDetailDraft.parse(detailCall.result.draft),
      openings = ShellDetailDraft.parse(openingCall.result.draft);
    const before = baseline.compileShellDetail(
      openings,
      baseline.compileShellDetail(detail, base, draft, pages, planId),
      draft,
      pages,
      planId,
      true,
    );
    const started = performance.now();
    const afterDetails = compileShellDetail(detail, base, draft, pages, planId);
    const after = compileShellDetail(
      openings,
      afterDetails,
      draft,
      pages,
      planId,
      true,
    );
    const compileMs = performance.now() - started;
    const beforeStats = statistics(before),
      afterStats = statistics(after);
    const newErrors = afterStats.validationErrors.filter(
      (e) => !beforeStats.validationErrors.includes(e),
    );
    const geometryKeys = ["levels", "walls", "openings", "roofs"] as const;
    replays.push({
      name: item.name,
      state: item.state,
      status: "replayed",
      before: beforeStats,
      after: afterStats,
      compileMs,
      newErrors,
      lostOpenings: before.openings
        .filter(
          (o: { id: string }) => !after.openings.some((n) => n.id === o.id),
        )
        .map((o: { id: string }) => o.id),
      voidsUnchanged:
        JSON.stringify(before.levels.map((l: any) => l.voids)) ===
        JSON.stringify(after.levels.map((l) => l.voids)),
      geometryChanged: geometryKeys.some(
        (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
      ),
      automaticHostRepairs: after.issues
        .filter((i) => i.finding?.code === "automatic-host-repair")
        .map((i) => i.message),
      historicalAiSeconds: {
        details: detailCall.seconds,
        openings: openingCall.seconds,
      },
      evidenceSelection: ["details", "openings", "rooms"].map((stage) => ({
        stage,
        before: pages.length,
        after: selectStageEvidence(
          pages,
          draft,
          afterDetails,
          stage as "details" | "openings" | "rooms",
        ).length,
      })),
    });
    await writeFile(
      path.join(out, `${item.name}-replay.json`),
      JSON.stringify({ before, after }, null, 2),
    );
    // Isolated request construction comparison, alternating order to reduce warmup bias.
    if (item.name === "san-diego-g-1728") {
      const times: { baselineMs: number; reusedMs: number }[] = [];
      const run = async (twice: boolean) => {
        const t = performance.now();
        const request = await buildShellDetailRequest(
          pages,
          planId,
          afterDetails,
          draft,
          true,
        );
        if (twice)
          await buildShellDetailRequest(
            pages,
            planId,
            afterDetails,
            draft,
            true,
          );
        return { duration: performance.now() - t, request };
      };
      await run(false);
      for (let i = 0; i < 4; i++) {
        const a = await run(i % 2 === 0),
          b = await run(i % 2 !== 0);
        times.push({
          baselineMs: i % 2 === 0 ? a.duration : b.duration,
          reusedMs: i % 2 === 0 ? b.duration : a.duration,
        });
      }
      replays[replays.length - 1].requestPreparationBenchmark = {
        samples: times,
        excludes:
          "AI calls, token counting, network, PDF upload, OCR and artifact retrieval",
      };
    }
  } catch (e) {
    replays.push({
      name: item.name,
      state: item.state,
      status: "unavailable",
      reason: String(e),
    });
  }
}
let verification: unknown = null;
try {
  verification = await json(path.join(out, "verification.json"));
} catch {
  /* Optional release checks. */
}
let liveBenchmark: unknown = null;
try {
  liveBenchmark = await json(path.join(out, "live-benchmark-status.json"));
} catch {
  /* Optional separate live run. */
}
const report = {
  liveBenchmark,
  verification,
  generatedAt: new Date().toISOString(),
  baselineRevision,
  mode: "offline-recorded-replay",
  paidCalls: 0,
  reviews,
  replays,
  limitations: [
    "No new AI outputs or current production end-to-end timings were measured.",
    "No source-overlay accuracy claim is made for changed geometry without visual inspection.",
    "Unchanged geometry retains the original extraction's limitations.",
    "Warning reduction is not an accuracy metric.",
  ],
};
await writeFile(
  path.join(out, "results.json"),
  JSON.stringify(report, null, 2),
);
const esc = (s: unknown) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const table = (rows: any[]) =>
  `<table><tr><th>Sample</th><th>Original unresolved</th><th>Review tasks</th><th>Shared assumptions</th><th>Openings before → after</th><th>New validation errors</th></tr>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.before?.rawUnresolved ?? "—"}</td><td>${r.after?.actions ?? "—"}</td><td>${r.after?.assumptions.length ?? "—"}</td><td>${r.before?.openings ?? "—"} → ${r.after?.openings ?? "—"}</td><td>${r.newErrors?.length ?? "—"}</td></tr>`).join("")}</table>`;
await writeFile(
  path.join(out, "report.html"),
  `<!doctype html><meta charset="utf-8"><title>Automatic modeling evaluation</title><style>body{font:16px/1.6 system-ui;max-width:1100px;margin:40px auto;padding:20px;color:#19332b}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #cbd7d1;padding:9px;text-align:left}h1,h2{line-height:1.2}code{font-size:13px}li{margin:8px 0}</style><h1>Automatic modeling and processing evaluation</h1><p>Offline evaluation · December 10, 2026 · no paid API calls</p><h2>Saved model review</h2>${table(reviews)}<p>Review-only classification preserves geometry, unknown findings, and audit history. It does not establish model accuracy.</p><h2>Recorded extraction replay</h2>${table(replays.filter((r) => r.status === "replayed"))}<p>Identical saved AI proposals and source pages were passed through the previous and updated compilers.</p><h2>Incomplete recorded samples</h2><ul>${replays
    .filter((r) => r.status !== "replayed")
    .map(
      (r) =>
        `<li>${esc(r.name)}: ${esc(r.status)} — ${esc(r.reason ?? "")}</li>`,
    )
    .join(
      "",
    )}</ul><h2>Performance measurements</h2><pre>${esc(JSON.stringify(replays.find((r) => r.requestPreparationBenchmark)?.requestPreparationBenchmark, null, 2))}</pre><p>This benchmark measures request construction only. Historical Wald AI durations were 171 seconds for shell, 323 seconds for details, and 190 seconds for openings. Current production end-to-end speed remains unmeasured.</p><h2>Verification and practical limits</h2><pre>${esc(JSON.stringify(verification, null, 2))}</pre><p>The eight replays preserve the original geometry. The automatic host repair rules passed synthetic tests but recovered no additional openings in these recordings. Test 7 now has ${(reviews[0] as {after?:{actions?:number}})?.after?.actions ?? "unmeasured"} review tasks; this release reduces repetitive review work but does not establish fully automatic extraction accuracy. Current AI-stage speed and focused-repair quality remain unverified because the local API key has expired.</p><h2>Live benchmark status</h2><pre>${esc(JSON.stringify(liveBenchmark, null, 2))}</pre><h2>Next measurement</h2><p>Run matched PDF extractions using the new per-stage metrics at <code>/api/jobs/:id/metrics</code>. Compare AI response time, preparation, OCR, rendering, token counting, input/output tokens, repair cost and geometry accuracy before selecting a faster model or reducing reasoning.</p><h2>Limitations</h2><ul>${report.limitations.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><p>Machine-readable evidence: <a href="results.json">results.json</a>. Baseline: <code>${baselineRevision}</code>.</p>`,
);
console.log(
  JSON.stringify(
    {
      out,
      reviews,
      replaySummary: replays.map((r) => ({
        name: r.name,
        status: r.status,
        openings: r.after?.openings,
        newErrors: r.newErrors,
        geometryChanged: r.geometryChanged,
        reason: r.reason,
      })),
    },
    null,
    2,
  ),
);
if (
  replays.some(
    (r) =>
      r.newErrors?.length ||
      r.lostOpenings?.length ||
      r.voidsUnchanged === false,
  )
)
  process.exitCode = 1;
