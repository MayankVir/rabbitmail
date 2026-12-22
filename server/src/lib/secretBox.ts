/** AES-256-GCM for secrets we must hold for a while (a customer's key for another provider). */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function key(secret: string) {
  return createHash("sha256").update(`rabbitmail-secretbox:${secret}`).digest();
}

/** The process-wide key: RM_SECRETS_KEY, else the admin token. */
export function secretsKey(env: NodeJS.ProcessEnv = process.env) {
  return env.RM_SECRETS_KEY || env.RM_ADMIN_TOKEN || "local-dev-secrets-key";
}

export function seal(plain: string, secret = secretsKey()): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
}

export function open(sealed: string, secret = secretsKey()): string {
  const [v, iv, tag, enc] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !enc) throw new Error("Unreadable sealed secret");
  const d = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
}
