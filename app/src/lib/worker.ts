import type { ProcessingTrace } from "./processing-metrics";
import { required, limit } from "./config";
import { z } from "zod";
export const TitleOcrSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  engine: z.literal("tesseract"),
  status: z.enum(["complete", "unreadable", "failed"]),
  text: z.string().max(24000),
  rotation: z.number().optional(),
  lines: z
    .array(
      z.object({
        text: z.string().max(250),
        confidence: z.number().min(0).max(100),
        region: z.array(z.number().min(0).max(1)).length(4),
      }),
    )
    .max(1200),
  attempts: z.number().int().nonnegative().optional(),
  timedOutAttempts: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  error: z.string().max(500).optional(),
});
export type TitleOcr = z.infer<typeof TitleOcrSchema>;

export interface Sheet {
  page: number;
  width: number;
  height: number;
  rotation: number;
  text: string;
  kind: string;
  sheet: string;
  revision: string;
  scanned: boolean;
  ocr?: TitleOcr;
  review?: {
    decision: "include" | "exclude";
    reason: string;
    by: string;
    at: string;
  };
}
export interface Manifest {
  indexingVersion?: 1;
  indexingComplete?: boolean;
  sha256: string;
  pageCount: number;
  sheets: Sheet[];
  warnings: string[];
}
export type DrawingGeometry = {
  boxedTags?: { text: string; x: number; y: number }[];
  version: 1;
  chainTicks?: [0 | 1, number, number, number][];
  ticks?: [0 | 1, number, number, number][];
  arrows?: [0 | 1, number, number, number][];
  marks: { axis: 0 | 1; inches: number; region: number[] }[];
  // Stroke axis, perpendicular position, start, end, pen width (displayed points).
  runs: [0 | 1, number, number, number, number][];
};
export interface PageEvidence {
  roofProfile?: {
    grids: { name: string; axis: number; at: number }[];
    fireplaces: number[][];
    spots: { inches: number; region: number[]; anchor?: number[] }[];
  } | null;
  roofMarks?: {
    kind: "chimney" | "parapet" | "drain" | "drain-note" | "overhang";
    region: number[];
    inches?: number;
  }[];
  skylightTags?: { text: string; region: number[] }[];
  drawingGeometry?: DrawingGeometry | null;
  evidenceVersion?: number;
  coordinateSpace?: string;
  sourceRotation?: number;
  page: number;
  width: number;
  height: number;
  rotation: number;
  text: string;
  lines: number[][];
  images: { region: number[]; base64: string }[];
}
export async function worker<T>(
  endpoint: string,
  planId: string,
  page?: number,
): Promise<T> {
  const url = new URL(endpoint, required("PDF_WORKER_URL"));
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${required("PDF_WORKER_TOKEN")}`,
    },
    body: JSON.stringify({
      source_url: `${required("APP_ORIGIN")}/api/worker-source/${planId}`,
      page,
      max_pages: limit("MAX_PDF_PAGES", 150),
      max_bytes: limit("MAX_UPLOAD_MB", 120) * 1024 * 1024,
    }),
    signal: AbortSignal.timeout(endpoint === "/ocr" ? 350000 : 240000),
  });
  if (!response.ok) {
    const fallback = `PDF service ${endpoint} returned HTTP ${response.status}. Retry PDF inspection or contact support if it repeats.`;
    const body = await response.json().catch(() => ({ detail: fallback }));
    throw new Error(
      typeof body?.detail === "string" && body.detail
        ? body.detail.slice(0, 1000)
        : fallback,
    );
  }
  return response.json() as Promise<T>;
}

export async function pageEvidence(
  planId: string,
  page: number,
  trace?: ProcessingTrace,
  withGeometry: boolean | "section" | "skylights" | "roof" | "profile" = false,
): Promise<PageEvidence> {
  const { database } = await import("./db");
  const { readArtifact, writeArtifact } = await import("./storage");
  const db = await database();
  const old = await db.query<{ data: { storageKey: string } }>(
    "SELECT data FROM page_artifacts WHERE plan_id=$1 AND page=$2",
    [planId, page],
  );
  let fallback: PageEvidence | undefined;
  if (old.rows[0]) {
    const read = () => readArtifact(old.rows[0].data.storageKey);
    const cached = (await (trace
      ? trace.measure("artifact_retrieval", read, page)
      : read())) as PageEvidence;
    if (cached.evidenceVersion === 2) {
      // Re-read prior geometry once to pick up fractional labels and
      // dimension ticks, retaining the original images used for extraction.
      if (
        !withGeometry ||
        (withGeometry === "profile"
          ? cached.roofProfile !== undefined
          : withGeometry === "roof"
            ? cached.roofMarks !== undefined
            : cached.drawingGeometry === null ||
              (withGeometry === "skylights"
                ? cached.skylightTags !== undefined
                : withGeometry === "section"
                  ? cached.drawingGeometry?.boxedTags !== undefined
                  : cached.drawingGeometry?.chainTicks !== undefined))
      )
        return cached;
      fallback = cached;
    }
  }
  const render = async () => {
    try {
      const fresh = await worker<PageEvidence>("/page", planId, page);
      if (!fallback) return fresh;
      // Preserve the images, text and coordinate space used by earlier stages.
      if (
        fresh.width !== fallback.width ||
        fresh.height !== fallback.height ||
        fresh.rotation !== fallback.rotation ||
        fresh.coordinateSpace !== fallback.coordinateSpace ||
        (fresh.sourceRotation ?? 0) !== (fallback.sourceRotation ?? 0) ||
        !("drawingGeometry" in fresh)
      )
        return fallback;
      if (withGeometry === "skylights" && !fresh.skylightTags) return fallback;
      if (withGeometry === "roof" && !fresh.roofMarks && !fresh.skylightTags)
        return fallback;
      return {
        ...fallback,
        drawingGeometry: fresh.drawingGeometry ?? fallback.drawingGeometry,
        roofProfile:
          fresh.roofProfile === undefined
            ? fallback.roofProfile
            : fresh.roofProfile,
        roofMarks: fresh.roofMarks ?? fallback.roofMarks,
        skylightTags: fresh.skylightTags ?? fallback.skylightTags,
      };
    } catch (error) {
      if (!fallback) throw error;
      return fallback;
    }
  };
  const data = await (trace
      ? trace.measure("rendering", render, page)
      : render()),
    key = `artifacts/${planId}/page-${page}-v2.json`;
  if (data === fallback) return data;
  // Recheck deletion before writing an artifact after an expensive render.
  await db.transaction(async (tx) => {
    const p = await tx.query(
      "SELECT p.id FROM projects p JOIN plans pl ON pl.project_id=p.id WHERE pl.id=$1 AND p.deleted_at IS NULL FOR UPDATE OF p",
      [planId],
    );
    if (!p.rows.length) throw new Error("Project deleted");
    await writeArtifact(key, data);
    await tx.query(
      "INSERT INTO page_artifacts(plan_id,page,data) VALUES($1,$2,$3) ON CONFLICT(plan_id,page) DO UPDATE SET data=EXCLUDED.data",
      [planId, page, JSON.stringify({ storageKey: key })],
    );
  });
  return data;
}
