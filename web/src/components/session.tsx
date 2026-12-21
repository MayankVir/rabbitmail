"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import { enc, isUserSession, loadSession, request, saveSession, sessionScope, type Session } from "@/lib/api";
import type { Inbox } from "@/lib/types";

interface Ctx {
  session: Session | null;
  ready: boolean;
  signIn(s: Session): void;
  signOut(): void;
  /** Console users: switch the organization being viewed. */
  switchOrg(orgId: string): void;
}

const SessionContext = createContext<Ctx | null>(null);

/* The session lives in localStorage. Reading it through useSyncExternalStore keeps the server
   render and first client render in agreement ("not ready") and syncs sign-outs across tabs. */
const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}
const notify = () => listeners.forEach((l) => l());
const snapshot = () => {
  try {
    return localStorage.getItem("rabbitmail.session") ?? "";
  } catch {
    return "";
  }
};
const serverSnapshot = () => null;

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const raw = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const ready = raw !== null;
  const session = useMemo(() => (raw ? loadSession() : null), [raw]);
  const signIn = useCallback((s: Session) => {
    saveSession(s);
    notify();
  }, []);
  const signOut = useCallback(() => {
    const current = loadSession();
    if (current && isUserSession(current)) request(current, "/auth/logout", { method: "POST" }).catch(() => undefined);
    saveSession(null);
    notify();
  }, []);
  const switchOrg = useCallback((orgId: string) => {
    const current = loadSession();
    if (!current) return;
    saveSession({ ...current, orgId });
    notify();
  }, []);
  const value = useMemo(() => ({ session, ready, signIn, signOut, switchOrg }), [session, ready, signIn, signOut, switchOrg]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/** Call the API with the current session. */
export function useApi() {
  const { session } = useSession();
  return useCallback(
    <T,>(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
      if (!session) throw new Error("Not signed in");
      return request<T>(session, path, init);
    },
    [session],
  );
}

/** SWR keyed by API path; pass null to skip. */
export function useApiData<T>(path: string | null, config?: SWRConfiguration<T>) {
  const { session } = useSession();
  return useSWR<T>(session && path ? [session.baseUrl, sessionScope(session), path] : null, ([, , p]: [string, string, string]) => request<T>(session!, p), {
    revalidateOnFocus: false,
    ...config,
  });
}

/** Every inbox in the organization (follows pagination), each with its last sent / received time. */
export function useAllInboxes(config?: SWRConfiguration<Inbox[]>) {
  const { session } = useSession();
  return useSWR<Inbox[]>(
    session ? [session.baseUrl, sessionScope(session), "all-inboxes"] : null,
    async () => {
      const all: Inbox[] = [];
      let token: string | null = null;
      do {
        const r: { inboxes: Inbox[]; next_page_token: string | null } = await request(session!, `/v0/inboxes?limit=100${token ? `&page_token=${enc(token)}` : ""}`);
        all.push(...r.inboxes);
        token = r.next_page_token;
      } while (token && all.length < 2000);
      return all;
    },
    { revalidateOnFocus: false, refreshInterval: 30_000, ...config },
  );
}

export interface MeOrg {
  organization_id: string;
  name: string;
  plan: string;
  role: "owner" | "admin" | "member" | "superadmin" | null;
  suspended_at: string | null;
}

/** The signed-in console user and the organizations they can open. Null for API-key sessions. */
export function useMe() {
  const { session } = useSession();
  return useSWR<{ user: NonNullable<Session["user"]>; organizations: MeOrg[] }>(
    session && isUserSession(session) ? [session.baseUrl, session.apiKey, "/auth/me"] : null,
    () => request(session!, "/auth/me"),
    { revalidateOnFocus: false },
  );
}

/** Role in the current organization: owner/admin/member/superadmin for users, "api_key" for key sessions. */
export function useRole() {
  const { session } = useSession();
  const { data: me } = useMe();
  if (!session) return null;
  if (!isUserSession(session)) return "api_key" as const;
  if (me?.user.is_superadmin) return "superadmin" as const;
  return me?.organizations.find((o) => o.organization_id === session.orgId)?.role ?? null;
}

export const canManage = (role: ReturnType<typeof useRole>) => role !== null && role !== "member";

/* ---------------- pod filter ----------------
   The pod being viewed inside the current organization ("" = all pods). Kept per org in
   localStorage so switching orgs never carries a pod id into an org that doesn't have it. */
const podKey = (orgId: string) => `rabbitmail.pod.${orgId}`;
const podListeners = new Set<() => void>();
function subscribePod(cb: () => void) {
  podListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    podListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

export function usePodFilter(): [string, (podId: string) => void] {
  const { session } = useSession();
  // Keyed by org id only: the session token must never end up in a storage key.
  const scope = session ? (session.orgId ?? "key") : "";
  const podId = useSyncExternalStore(
    subscribePod,
    () => {
      try {
        return scope ? (localStorage.getItem(podKey(scope)) ?? "") : "";
      } catch {
        return "";
      }
    },
    () => "",
  );
  const set = useCallback(
    (id: string) => {
      try {
        if (id) localStorage.setItem(podKey(scope), id);
        else localStorage.removeItem(podKey(scope));
      } catch {
        /* storage blocked: the filter just doesn't persist */
      }
      podListeners.forEach((l) => l());
    },
    [scope],
  );
  return [podId, set];
}

/** `&pod_id=…` for list URLs when a pod is selected. */
export const podParam = (podId: string) => (podId ? `&pod_id=${enc(podId)}` : "");
