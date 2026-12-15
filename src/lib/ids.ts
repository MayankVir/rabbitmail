import { createHash, randomBytes, randomUUID } from "node:crypto";
import { badRequest } from "./errors";

export const uuid = () => randomUUID();
export const eventId = () => `evt_${randomUUID().replace(/-/g, "")}`;
export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/** API keys look like rm_<8 char prefix>_<secret>. Only the SHA-256 hash is stored. */
export function newApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString("base64url").slice(0, 8);
  const secret = randomBytes(24).toString("base64url");
  const key = `rm_${prefix}_${secret}`;
  return { key, prefix, hash: sha256(key) };
}

/** Webhook signing secret in the Standard Webhooks / Svix format. */
export const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64")}`;

/** Opaque cursor for keyset pagination over (timestamp, id). */
export interface Cursor {
  t: string;
  id: string;
}
export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
export function decodeCursor(token: string | undefined | null): Cursor | null {
  if (!token) return null;
  try {
    const c = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    if (typeof c?.t === "string" && isUuid(c?.id)) return c;
  } catch {
    /* fall through */
  }
  throw badRequest("Invalid page_token", "Pass the next_page_token from a previous response unchanged.");
}
