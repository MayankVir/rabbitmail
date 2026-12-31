/** Browser client for the RabbitMail API. The session lives in localStorage. */

export interface SessionUser {
  user_id: string;
  username: string;
  email: string | null;
  is_superadmin: boolean;
}

export interface Session {
  baseUrl: string;
  /** Either a console session token (rms_…) or an API key (rm_…). */
  apiKey: string;
  /** Console users only: the organization being viewed, sent as X-Org-Id. */
  orgId?: string | null;
  user?: SessionUser | null;
}

export const isUserSession = (s: Session | null | undefined) => !!s?.apiKey.startsWith("rms_");

/** Changes whenever the credential or the selected organization does, so cached data never crosses orgs. */
export const sessionScope = (s: Session) => `${s.apiKey}|${s.orgId ?? ""}`;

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
    /** Seconds the server asked us to wait before trying again (429 / 503), when it said. */
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export async function request<T>(session: Session, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(`${session.baseUrl.replace(/\/$/, "")}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${session.apiKey}`,
      ...(session.orgId ? { "x-org-id": session.orgId } : {}),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const d = (data && typeof data === "object" ? data : {}) as { code?: string; message?: string; fix?: string; retry_after_sec?: number };
    const header = Number(res.headers.get("retry-after"));
    const retryAfter = typeof d.retry_after_sec === "number" ? d.retry_after_sec : header > 0 ? header : undefined;
    throw new ApiError(res.status, d.code ?? "error", d.message ?? `Request failed (${res.status})`, d.fix, retryAfter);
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
