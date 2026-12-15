/**
 * Idempotency-Key header for sends: the first request with a key runs; later requests with the
 * same key and body get the stored response; the same key with a different body is rejected.
 */
import type { Services } from "../lib/services";
import { ApiError, conflict, unprocessable } from "../lib/errors";
import { sha256 } from "../lib/ids";

export interface StoredResponse {
  status: number;
  body: unknown;
}

export async function withIdempotency(
  s: Services,
  orgId: string,
  key: string | undefined,
  requestFingerprint: string,
  run: () => Promise<StoredResponse>,
): Promise<StoredResponse> {
  if (!key) return run();
  if (key.length > 255) throw unprocessable("invalid_idempotency_key", "Idempotency-Key must be at most 255 characters");
  const hash = sha256(requestFingerprint);
  const claimed = await s.db.one(
    `INSERT INTO idempotency_keys (org_id, key, request_hash) VALUES ($1::uuid, $2, $3)
     ON CONFLICT (org_id, key) DO NOTHING RETURNING key`,
    [orgId, key, hash],
  );
  if (!claimed) {
    const prev = await s.db.one<any>("SELECT * FROM idempotency_keys WHERE org_id = $1::uuid AND key = $2", [orgId, key]);
    if (prev.request_hash !== hash) {
      throw unprocessable("idempotency_key_reused", "This Idempotency-Key was used with a different request", "Use a new key for a new request.");
    }
    if (prev.status_code === null) throw conflict("idempotency_in_progress", "A request with this Idempotency-Key is still in progress");
    return { status: prev.status_code, body: prev.response };
  }
  try {
    const res = await run();
    await s.db.exec("UPDATE idempotency_keys SET status_code = $3::int, response = $4::jsonb WHERE org_id = $1::uuid AND key = $2", [
      orgId,
      key,
      res.status,
      (res.body ?? null) as Record<string, unknown> | null,
    ]);
    return res;
  } catch (e) {
    // Client errors are final for this key; anything else frees the key for a retry.
    if (e instanceof ApiError && e.status < 500 && e.status !== 429) {
      await s.db.exec("UPDATE idempotency_keys SET status_code = $3::int, response = $4::jsonb WHERE org_id = $1::uuid AND key = $2", [
        orgId,
        key,
        e.status,
        e.toJSON(),
      ]);
    } else {
      await s.db.exec("DELETE FROM idempotency_keys WHERE org_id = $1::uuid AND key = $2", [orgId, key]);
    }
    throw e;
  }
}

/** Scheduled: keys expire after 24 hours. */
export async function purgeIdempotencyKeys(s: Services) {
  return s.db.exec("DELETE FROM idempotency_keys WHERE created_at < $1::timestamptz - interval '24 hours'", [s.now()]);
}
