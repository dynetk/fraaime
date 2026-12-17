export type ProcessingMetric = {
  operation: string;
  durationMs: number;
  status: "complete" | "failed";
  page?: number;
};
export class ProcessingTrace {
  readonly startedAt = new Date().toISOString();
  readonly metrics: ProcessingMetric[] = [];
  async measure<T>(
    operation: string,
    action: () => Promise<T>,
    page?: number,
  ): Promise<T> {
    const start = performance.now();
    let status: ProcessingMetric["status"] = "failed";
    try {
      const result = await action();
      status = "complete";
      return result;
    } finally {
      this.metrics.push({
        operation,
        durationMs: Math.round(performance.now() - start),
        status,
        ...(page ? { page } : {}),
      });
    }
  }
}
