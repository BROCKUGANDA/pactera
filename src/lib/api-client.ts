"use client";

// Typed API client — the frontend never decides financial state; it renders and
// submits, and the server domain layer is the single source of truth.

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: unknown,
    public status?: number
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new ApiError("OFFLINE", "You are offline — this change was not sent");
  }
  let res: Response;
  try {
    res = await fetch(path, {
    ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      credentials: "same-origin",
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("OFFLINE", "Network unavailable — this change was not sent");
  }
  const json = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { code: string; message: string; details?: unknown };
  };
  if (!res.ok) {
    throw new ApiError(
      json.error?.code ?? "INTERNAL",
      json.error?.message ?? `Request failed (${res.status})`,
      json.error?.details,
      res.status
    );
  }
  return json.data as T;
}

export const api = {
  get: <T,>(path: string) => request<T>(path),
  post: <T,>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T,>(path: string, body?: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  patch: <T,>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  del: <T,>(path: string) => request<T>(path, { method: "DELETE" }),
};
