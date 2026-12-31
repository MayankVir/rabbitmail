/**
 * Small in-process caches for lookups that every send repeats and that rarely change (allow/block
 * lists, a domain's suspension and SES tenant, stored-mail totals). One cache per Services
 * instance, so tests never share entries; ages are measured with s.now(), so a test that moves
 * its clock forward also expires them.
 *
 * Writes made in this process clear the entry right away (see the invalidate calls). Writes made by
 * another process (the worker) are seen once the entry expires, after at most `ttlMs`.
 */
import type { Services } from "./services";

interface Entry {
  value: unknown;
  at: number;
}

const stores = new WeakMap<Services, Map<string, Entry>>();
const MAX_ENTRIES = 10_000;

function store(s: Services) {
  let m = stores.get(s);
  if (!m) stores.set(s, (m = new Map()));
  return m;
}

/** The cached value for `key` if younger than ttlMs; otherwise load it, store it and return it. */
export async function cached<T>(s: Services, key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const m = store(s);
  const now = s.now().getTime();
  const hit = m.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as T;
  const value = await load();
  if (m.size >= MAX_ENTRIES) m.clear();
  m.set(key, { value, at: now });
  return value;
}

/** Read without loading: the entry and its age, or undefined. */
export function peek<T>(s: Services, key: string): { value: T; ageMs: number } | undefined {
  const hit = store(s).get(key);
  return hit ? { value: hit.value as T, ageMs: s.now().getTime() - hit.at } : undefined;
}

export function put<T>(s: Services, key: string, value: T, at = s.now().getTime()) {
  const m = store(s);
  if (m.size >= MAX_ENTRIES) m.clear();
  m.set(key, { value, at });
}

/** Drop every entry whose key starts with prefix. */
export function invalidate(s: Services, prefix: string) {
  const m = store(s);
  for (const k of m.keys()) if (k.startsWith(prefix)) m.delete(k);
}
