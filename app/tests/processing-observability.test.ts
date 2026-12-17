import test from "node:test";
import assert from "node:assert/strict";
import { openLocal, now } from "../src/lib/db";
import { processPlan } from "../src/workflows/process-plan";

test("parallel OCR stays bounded at two, merges every title and persists stage timings", async () => {
  const db = await openLocal();
  const shared = globalThis as typeof globalThis & {
    fraaimeDb?: Promise<typeof db>;
  };
  const oldDb = shared.fraaimeDb,
    oldFetch = globalThis.fetch;
  const keys = ["PDF_WORKER_URL", "PDF_WORKER_TOKEN", "APP_ORIGIN"];
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  let active = 0,
    maxActive = 0;
  try {
    shared.fraaimeDb = Promise.resolve(db);
    process.env.PDF_WORKER_URL = "https://worker.invalid";
    process.env.PDF_WORKER_TOKEN = "test-only";
    process.env.APP_ORIGIN = "https://app.invalid";
    const stamp = now();
    await db.query(
      "INSERT INTO projects(id,name,owner_email,created_at) VALUES('p','Test','owner',$1)",
      [stamp],
    );
    await db.query(
      "INSERT INTO plans(id,project_id,filename,size_bytes,storage_key,manifest,created_at) VALUES('plan','p','test.pdf',1,'none',$1,$2)",
      [
        JSON.stringify({
          sha256: "test",
          pageCount: 3,
          warnings: [],
          indexingVersion: 1,
          sheets: [1, 2, 3].map((page) => ({
            page,
            text: "",
            kind: "unclassified",
            scanned: true,
            sheet: "",
            width: 1000,
            height: 1000,
            rotation: 0,
          })),
        }),
        stamp,
      ],
    );
    await db.query(
      "INSERT INTO jobs(id,project_id,plan_id,state,phase,pages,budget_usd,created_at,updated_at) VALUES('job','p','plan','preparing','Inspecting','[]',1,$1,$1)",
      [stamp],
    );
    globalThis.fetch = async (_url, init) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const page = JSON.parse(String(init?.body)).page;
      await new Promise((resolve) => setTimeout(resolve, page === 1 ? 35 : 10));
      active--;
      return Response.json({
        version: 2,
        engine: "tesseract",
        status: "complete",
        text: `SHEET A${page}`,
        lines: [],
      });
    };
    await processPlan("job", "inspect");
    assert.equal(maxActive, 2);
    const manifest = (
      await db.query<{ manifest: any }>(
        "SELECT manifest FROM plans WHERE id='plan'",
      )
    ).rows[0].manifest;
    assert.deepEqual(
      manifest.sheets.map((s: any) => s.ocr.text),
      ["SHEET A1", "SHEET A2", "SHEET A3"],
    );
    assert.equal(manifest.indexingComplete, true);
    assert.equal(
      (await db.query("SELECT state FROM jobs WHERE id='job'")).rows[0].state,
      "needs_selection",
    );
    const metrics = (
      await db.query<{ detail: any }>(
        "SELECT detail FROM audit WHERE action='processing.metrics'",
      )
    ).rows;
    assert.equal(metrics.filter((m) => m.detail.stage === "ocr").length, 3);
    assert(metrics.every((m) => m.detail.jobId === "job"));
  } finally {
    shared.fraaimeDb = oldDb;
    globalThis.fetch = oldFetch;
    for (const k of keys)
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    await db.close?.();
  }
});
