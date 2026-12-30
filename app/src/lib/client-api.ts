export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T = any>(
  url: string,
  method = "GET",
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch("/api/" + url, {
    method,
    signal,
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  const b = await r.json();
  if (!r.ok)
    throw new ApiError(
      r.status,
      b.error + (b.details ? " · " + b.details.join("; ") : ""),
    );
  return b;
}
