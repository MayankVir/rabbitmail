"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import { loadSession, request, saveSession, type Session } from "@/lib/api";

interface Ctx {
  session: Session | null;
  ready: boolean;
  signIn(s: Session): void;
  signOut(): void;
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
    saveSession(null);
    notify();
  }, []);
  const value = useMemo(() => ({ session, ready, signIn, signOut }), [session, ready, signIn, signOut]);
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
  return useSWR<T>(session && path ? [session.baseUrl, session.apiKey, path] : null, ([, , p]: [string, string, string]) => request<T>(session!, p), {
    revalidateOnFocus: false,
    ...config,
  });
}
