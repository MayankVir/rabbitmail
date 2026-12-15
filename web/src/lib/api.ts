/** Browser client for the RabbitMail API. The session (API URL + key) lives in localStorage. */

export interface Session {
  baseUrl: string;
  apiKey: string;
}

const STORAGE_KEY = "rabbitmail.session";

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: session lasts for this tab only */
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fix?: string,
  ) {
    super(message);
  }
}

export async function request<T>(session: Session, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${session.baseUrl.replace(/\/$/, "")}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${session.apiKey}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const d = (data ?? {}) as { code?: string; message?: string; fix?: string };
    throw new ApiError(res.status, d.code ?? "error", d.message ?? `Request failed (${res.status})`, d.fix);
  }
  return (data ?? text) as T;
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

export const enc = encodeURIComponent;
