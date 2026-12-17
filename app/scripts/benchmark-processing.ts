/** Matched, opt-in public-plan benchmark. Uses cached PDF evidence; never saves projects. */
import { readFile, writeFile, mkdir, open, unlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractShell, buildShellRequest } from "../src/lib/shell-provider";
import {
  extractShellDetail,
  buildShellDetailRequest,
} from "../src/lib/shell-detail-provider";
import { buildFocusedRepairRequest } from "../src/lib/focused-repair";
import { selectStageEvidence } from "../src/lib/stage-evidence";
import { countRequestReservation } from "../src/lib/request-budget";
import { usageCost, SOL_MODEL } from "../src/lib/ai-config";
import { modelFindings } from "../src/lib/model-findings";
import { validateModel } from "../src/lib/model";
import type { PageEvidence } from "../src/lib/worker";
import type { ShellDraftData } from "../src/lib/shell";

if (!process.argv.includes("--run"))
  throw Error("Explicit --run is required for billable provider calls.");
const out = path.resolve(
  process.argv.find((a) => a.startsWith("--out="))?.slice(6) ??
    ".local/evaluations/automatic-modeling-2026-12-10/live",
);
const budget = Number(
  process.argv.find((a) => a.startsWith("--budget="))?.slice(9),
);
if (!Number.isFinite(budget) || budget <= 0 || budget > 8)
  throw Error("Supply a positive benchmark budget, maximum $8.");
const root = ".local/evaluations/public-samples-2026-11-10";
const read = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const original = await read(`${root}/results.json`);
if (original.totals.conservativeBudgetCommittedUsd + budget > 30)
  throw Error("Would exceed the approved public-sample budget.");
await mkdir(out, { recursive: true });
// Refuse to overwrite or repeat uncertain paid attempts on restart.
const lock = await open(path.join(out, "started.lock"), "wx");
await lock.close();
const name = "san-diego-g-1728";
const recorded = await read(`${root}/calls/${name}--shell.json`);
const pages = (await Promise.all(
  recorded.sourcePages.map(
    async (n: number) => (await read(`${root}/page/${name}-${n}.json`)).result,
  ),
)) as PageEvidence[];
const source = execFileSync(
  "/Library/Developer/CommandLineTools/usr/bin/git",
  ["show", "HEAD:app/src/lib/shell-detail-provider.ts"],
  { encoding: "utf8" },
).replace(
  /from "\.\/(.*?)"/g,
  (_, file) => `from ${JSON.stringify(path.resolve("src/lib", `${file}.ts`))}`,
);
const oldPath = path.join(out, "baseline-provider.ts");
await writeFile(oldPath, source);
const old = await import(pathToFileURL(oldPath).href);
const ledger: any = {
  case: name,
  budget,
  previousDatasetCommittedUsd: original.totals.conservativeBudgetCommittedUsd,
  startedAt: new Date().toISOString(),
  stages: [],
  runs: [],
};
let committed = 0;
const save = () =>
  writeFile(path.join(out, "benchmark.json"), JSON.stringify(ledger, null, 2));
await save();
// A dataset-wide reservation survives crashes and prevents new output folders
// from resetting the user's total spending cap.
const spendPath = path.join(root, "automatic-benchmark-spend.json");
const spendLockPath = path.join(root, "automatic-benchmark-spend.lock");
const spendLock = await open(spendLockPath, "wx");
await spendLock.close();
let spend: Record<string, number> = {};
let reservedRun = false;
try {
  try {
    spend = await read(spendPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const previous = Object.values(spend).reduce((sum, value) => {
    if (!Number.isFinite(value) || value < 0)
      throw Error("Invalid benchmark spend ledger");
    return sum + value;
  }, 0);
  if (original.totals.conservativeBudgetCommittedUsd + previous + budget > 30)
    throw Error(
      "Would exceed the approved dataset cap including previous benchmark attempts.",
    );
  spend[out] = budget;
  await writeFile(spendPath, JSON.stringify(spend, null, 2));
  reservedRun = true;
  for (const variant of ["baseline", "optimized"] as const) {
    const runStart = performance.now();
    let result: any, draft: ShellDraftData;
    for (const stage of [
      "shell",
      "details",
      "openings",
      "rooms",
      ...(variant === "optimized" ? ["repair"] : []),
    ]) {
      const started = performance.now();
      const selected =
        variant === "optimized" && stage !== "shell" && stage !== "repair"
          ? selectStageEvidence(
              pages,
              draft!,
              result.model,
              stage as "details" | "openings" | "rooms",
            )
          : pages;
      const builder =
        variant === "baseline"
          ? old.buildShellDetailRequest
          : buildShellDetailRequest;
      const focused =
        stage === "repair"
          ? await buildFocusedRepairRequest(pages, result.model, draft!)
          : null;
      if (stage === "repair" && !focused) continue;
      const request =
        focused?.request ??
        (stage === "shell"
          ? buildShellRequest(pages, `eval-${name}`, name)
          : await builder(
              selected,
              `eval-${name}`,
              result.model,
              draft!,
              stage === "openings",
              stage === "rooms",
            ));
      const preparationMs = performance.now() - started;
      const countStart = performance.now();
      let reservation;
      try {
        reservation = await countRequestReservation(request);
      } catch (error) {
        ledger.blocked = {
          stage,
          variant,
          message: error instanceof Error ? error.message : "Preflight failed",
          generationStarted: false,
        };
        await save();
        throw error;
      }
      const countMs = performance.now() - countStart;
      if (committed + reservation.reservedUsd > budget) {
        ledger.stopped = "Insufficient remaining reservation budget";
        await save();
        throw Error(ledger.stopped);
      }
      committed += reservation.reservedUsd;
      const entry: any = {
        variant,
        stage,
        status: "started",
        startedAt: new Date().toISOString(),
        preparationMs,
        countMs,
        reservation,
        selectedPages: selected.map((p) => p.page),
      };
      ledger.stages.push(entry);
      await save();
      console.log(
        JSON.stringify({
          variant,
          stage,
          inputTokens: reservation.inputTokens,
          reservedUsd: reservation.reservedUsd,
        }),
      );
      try {
        // Baseline intentionally rebuilds its request, reproducing the old path.
        const sent =
          variant === "baseline"
            ? stage === "shell"
              ? buildShellRequest(pages, `eval-${name}`, name)
              : await builder(
                  pages,
                  `eval-${name}`,
                  result.model,
                  draft!,
                  stage === "openings",
                  stage === "rooms",
                )
            : request;
        result =
          stage === "shell"
            ? await extractShell(pages, `eval-${name}`, name, sent)
            : await extractShellDetail(
                pages,
                `eval-${name}`,
                result.model,
                draft!,
                stage === "openings" || stage === "repair",
                stage === "rooms",
                sent,
                focused?.targets,
              );
        if (stage === "shell") draft = result.draft;
        const actual = usageCost(
          result.inputTokens,
          result.outputTokens,
          result.cachedInputTokens,
          SOL_MODEL,
        );
        committed += Math.max(actual, 0) - reservation.reservedUsd;
        Object.assign(entry, {
          status: "complete",
          elapsedMs: performance.now() - started,
          timing: result.timing,
          costUsd: actual,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cachedInputTokens: result.cachedInputTokens,
          reasoningTokens: result.reasoningTokens,
          responseId: result.responseId,
        });
        await writeFile(
          path.join(out, `${variant}-${stage}.json`),
          JSON.stringify(result, null, 2),
        );
        await save();
      } catch (e) {
        Object.assign(entry, {
          status: "uncertain-or-failed",
          elapsedMs: performance.now() - started,
          error: e instanceof Error ? e.message : "Failed",
        });
        await save();
        throw e;
      }
    }
    ledger.runs.push({
      variant,
      elapsedMs: performance.now() - runStart,
      walls: result.model.walls.length,
      openings: result.model.openings.length,
      roofs: result.model.roofs.length,
      roomZones: result.model.trussZones?.length ?? 0,
      actions: modelFindings(result.model).actions.length,
      validation: validateModel(result.model),
      unplaced: result.model.unresolvedObservations?.length ?? 0,
    });
    await save();
  }
  ledger.completedAt = new Date().toISOString();
  ledger.committedUsd = committed;
  ledger.caveats = [
    "Cached evidence: excludes upload, inspection, rendering, OCR and job queue.",
    "One sample per variant; provider load, caching and nondeterminism affect timing and geometry.",
    "Baseline runs first; this is a diagnostic comparison, not an accuracy benchmark.",
  ];
  await save();
  console.log(JSON.stringify({ runs: ledger.runs, committedUsd: committed }));
} finally {
  if (reservedRun) {
    spend[out] = ledger.stages.reduce(
      (total: number, stage: any) =>
        total +
        (stage.status === "complete"
          ? stage.costUsd
          : stage.reservation.reservedUsd),
      0,
    );
    await writeFile(spendPath, JSON.stringify(spend, null, 2));
  }
  await unlink(spendLockPath);
}
