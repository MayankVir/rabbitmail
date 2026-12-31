"use client";

import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
  keepPreviousData as keepPrevious,
  useIsMutating,
  useQuery,
  useQueryClient,
  type Query,
  type QueryKey,
} from "@tanstack/react-query";
import { ApiError, enc, isUserSession, loadSession, request, saveSession, sessionScope, type Session } from "@/lib/api";
import type { Inbox } from "@/lib/types";

/* ---------------- server state (TanStack Query) ----------------
   One cache for every API read. Rules that keep the API from being hammered:
   - Identical reads share one request and one cache entry; data younger than 30 s is reused when a
     page mounts, instead of fetched again.
   - Polling stops while the tab is hidden (refetchIntervalInBackground: false). When the tab
     becomes visible again (the visibilitychange event, which TanStack's focus manager listens to),
     queries on screen whose data is older than 30 s fetch once.
   - Polling pauses while a write (POST/PATCH/PUT/DELETE through useApi) is in progress; reads of
     the resource being written are cancelled when it starts and fetched once when it finishes.
   - Failed reads retry once, and only for 429, 5xx or network errors, waiting as long as the
     server's Retry-After asks. A 4xx answer is final. */

const WRITE = ["write"];
const STALE_MS = 30_000;

function retryable(failures: number, e: unknown) {
  if (failures >= 1) return false;
  if (e instanceof ApiError) return e.status === 429 || e.status >= 500;
  return !(e instanceof DOMException && e.name === "AbortError");
}
const retryDelay = (attempt: number, e: unknown) =>
  e instanceof ApiError && e.retryAfter ? Math.min(e.retryAfter * 1000, 30_000) : Math.min(1500 * 2 ** attempt, 10_000);

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_MS,
        refetchOnWindowFocus: true,
        refetchIntervalInBackground: false,
        retry: retryable,
        retryDelay,
      },
      // A write is never retried or held back while offline: it fails at once, as plain fetch did.
      mutations: { retry: false, networkMode: "always" },
    },
  });
}

/** Path without its query string: "/v0/inboxes?limit=100" -> "/v0/inboxes". */
const bare = (path: string) => path.split(/[?#]/)[0].replace(/\/$/, "");

/**
 * Reads affected by a write to `path`: the same resource, the collection it belongs to, and
 * anything under it. A write to /v0/inboxes/a touches /v0/inboxes?…, /v0/inboxes/a and
 * /v0/inboxes/a/threads…, but not /v0/domains.
 */
function affectedBy(scope: readonly [string, string], path: string) {
  const target = bare(path);
  const parent = target.slice(0, target.lastIndexOf("/"));
  return (q: Query) => {
    const [base, sc, p] = q.queryKey as [unknown, unknown, unknown];
    if (base !== scope[0] || sc !== scope[1] || typeof p !== "string") return false;
    const qp = bare(p);
    return qp === target || qp === parent || qp.startsWith(`${target}/`);
  };
}

/** A polling interval, switched off while a write is in flight so reads never race it. */
function usePollInterval<T>(interval: number | ((data: T | undefined) => number) | undefined) {
  const writing = useIsMutating({ mutationKey: WRITE }) > 0;
  if (writing || !interval) return false as const;
  if (typeof interval === "number") return interval;
  return (q: Query<T, Error, T, QueryKey>) => interval(q.state.data) || false;
}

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
  const [queryClient] = useState(makeQueryClient);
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
    queryClient.clear();
    notify();
  }, [queryClient]);
  const switchOrg = useCallback((orgId: string) => {
    const current = loadSession();
    if (!current) return;
    saveSession({ ...current, orgId });
    notify();
  }, []);
  const value = useMemo(() => ({ session, ready, signIn, signOut, switchOrg }), [session, ready, signIn, signOut, switchOrg]);
  return (
    <QueryClientProvider client={queryClient}>
      <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
    </QueryClientProvider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

type RequestInit = { method?: string; body?: unknown; headers?: Record<string, string> };

/**
 * Call the API with the current session. Writes go through the query cache as mutations: while one
 * runs, polling pauses and in-flight reads of the same resource are cancelled; when it settles,
 * those reads fetch once (if on screen) or are marked stale (if not).
 */
export function useApi() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  return useCallback(
    <T,>(path: string, init?: RequestInit) => {
      if (!session) throw new Error("Not signed in");
      if ((init?.method ?? "GET").toUpperCase() === "GET") return request<T>(session, path, init);
      const affected = affectedBy([session.baseUrl, sessionScope(session)], path);
      const write = new MutationObserver<T, Error, void>(queryClient, {
        mutationKey: WRITE,
        mutationFn: () => request<T>(session, path, init),
        onMutate: async () => {
          await queryClient.cancelQueries({ predicate: affected });
        },
        // Not awaited: the caller gets its answer without waiting for the refetch.
        onSettled: () => void queryClient.invalidateQueries({ predicate: affected }),
      });
      // Detach once settled so the finished mutation can be garbage-collected.
      return write.mutate().finally(() => write.reset());
    },
    [session, queryClient],
  );
}

export interface DataOptions<T> {
  /** Poll every n ms (or a function of the current data; 0 = stop). Paused while the tab is hidden. */
  refreshInterval?: number | ((data: T | undefined) => number);
  /** Keep showing the previous key's data while a new key loads (filters, date ranges). */
  keepPreviousData?: boolean;
  /** How long data counts as fresh (not refetched on mount or tab return). Default 30 s. */
  staleTime?: number;
}

/** Re-fetch (or, given data, overwrite) one cached read. Joins a fetch already in flight. */
function useMutate<T>(key: QueryKey) {
  const queryClient = useQueryClient();
  const hash = JSON.stringify(key);
  return useCallback(
    async (next?: T, opts?: { revalidate?: boolean }) => {
      const k = JSON.parse(hash) as QueryKey;
      if (next !== undefined) queryClient.setQueryData(k, next);
      if (opts?.revalidate === false) return;
      await queryClient.invalidateQueries({ queryKey: k, exact: true }, { cancelRefetch: false });
    },
    [queryClient, hash],
  );
}

/** A cached GET of an API path; pass null to skip. */
export function useApiData<T>(path: string | null, options: DataOptions<T> = {}) {
  const { session } = useSession();
  const key = [session?.baseUrl ?? "", session ? sessionScope(session) : "", path ?? ""] as const;
  const refetchInterval = usePollInterval<T>(options.refreshInterval);
  const q = useQuery<T, Error, T, QueryKey>({
    queryKey: key,
    queryFn: ({ signal }) => request<T>(session!, path!, { signal }),
    enabled: !!session && !!path,
    refetchInterval,
    placeholderData: options.keepPreviousData ? keepPrevious : undefined,
    staleTime: options.staleTime ?? STALE_MS,
  });
  const mutate = useMutate<T>(key);
  return {
    data: q.data,
    error: q.error ?? undefined,
    /** First load of this key (also while older data is shown as a placeholder). */
    isLoading: q.isLoading || (q.isPlaceholderData && q.isFetching),
    /** Any fetch in flight, polling included. */
    isValidating: q.isFetching,
    /** When the shown data was fetched (ms), 0 before the first response. */
    updatedAt: q.dataUpdatedAt,
    mutate,
  };
}

/** Every inbox in the organization (follows pagination), each with its last sent / received time. */
export function useAllInboxes(options: Pick<DataOptions<Inbox[]>, "refreshInterval"> = {}) {
  const { session } = useSession();
  // "/v0/inboxes" path, so writes to inboxes refresh it.
  const key = [session?.baseUrl ?? "", session ? sessionScope(session) : "", "/v0/inboxes?all"] as const;
  const refetchInterval = usePollInterval<Inbox[]>(options.refreshInterval ?? 60_000);
  const q = useQuery<Inbox[], Error, Inbox[], QueryKey>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const all: Inbox[] = [];
      let token: string | null = null;
      do {
        const r: { inboxes: Inbox[]; next_page_token: string | null } = await request(session!, `/v0/inboxes?limit=100${token ? `&page_token=${enc(token)}` : ""}`, { signal });
        all.push(...r.inboxes);
        token = r.next_page_token;
      } while (token && all.length < 2000);
      return all;
    },
    enabled: !!session,
    refetchInterval,
  });
  const mutate = useMutate<Inbox[]>(key);
  return { data: q.data, error: q.error ?? undefined, isLoading: q.isLoading, isValidating: q.isFetching, mutate };
}

export interface MeOrg {
  organization_id: string;
  name: string;
  plan: string;
  role: "owner" | "admin" | "member" | "superadmin" | null;
  suspended_at: string | null;
}

type Me = { user: NonNullable<Session["user"]>; organizations: MeOrg[] };

/** The signed-in console user and the organizations they can open. Null for API-key sessions. */
export function useMe() {
  const { session } = useSession();
  const user = !!session && isUserSession(session);
  // Not scoped to the org: switching organizations reuses it.
  const key = [session?.baseUrl ?? "", user ? session.apiKey : "", "/auth/me"] as const;
  const q = useQuery<Me, Error, Me, QueryKey>({
    queryKey: key,
    queryFn: ({ signal }) => request<Me>(session!, "/auth/me", { signal }),
    enabled: user,
    staleTime: 5 * 60_000,
  });
  const mutate = useMutate<Me>(key);
  return { data: q.data, error: q.error ?? undefined, isLoading: q.isLoading, mutate };
}

/** Polling interval for hand-written queries (useQuery / useInfiniteQuery): paused during writes. */
export { usePollInterval };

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
