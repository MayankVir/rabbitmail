/** In-memory service implementations for tests and the local dev server. */
import { randomUUID } from "node:crypto";
import type { Blob, Bus, Dns, EventRecord, Mailer, PresignOptions, RateLimiter, SendRawInput, WsConnection, WsGateway } from "./services";

export class MemoryBlob implements Blob {
  objects = new Map<string, Buffer>();
  async put(key: string, body: Buffer | string, _contentType?: string) {
    this.objects.set(key, Buffer.isBuffer(body) ? body : Buffer.from(body));
  }
  async get(key: string) {
    const b = this.objects.get(key);
    if (!b) throw Object.assign(new Error(`NoSuchKey: ${key}`), { name: "NoSuchKey" });
    return b;
  }
  async presign(key: string, expiresInSec: number, _downloadName?: string, opts: PresignOptions = {}) {
    const extra = (opts.inline ? "&disposition=inline" : "") + (opts.contentType ? `&type=${encodeURIComponent(opts.contentType)}` : "");
    return `memory://${key}?expires=${expiresInSec}${extra}`;
  }
  async delete(keys: string[]) {
    keys.forEach((k) => this.objects.delete(k));
  }
}

export class MemoryMailer implements Mailer {
  sent: (SendRawInput & { sesMessageId: string })[] = [];
  identities = new Map<string, { selector: string; mailFrom: string; verified: boolean; tenant?: string }>();
  tenants = new Set<string>();
  /** Pre-existing identities in the SES account that we must never take over. */
  foreign = new Set<string>();
  failNextSend: Error | null = null;

  async sendRaw(input: SendRawInput) {
    if (this.failNextSend) {
      const e = this.failNextSend;
      this.failNextSend = null;
      throw e;
    }
    const sesMessageId = `0109${randomUUID().replace(/-/g, "")}-000000`;
    this.sent.push({ ...input, sesMessageId });
    return { sesMessageId };
  }
  async createDomainIdentity(input: { domain: string; selector: string; mailFromDomain: string; tenant?: string }) {
    if (this.identities.has(input.domain) || this.foreign.has(input.domain)) {
      throw Object.assign(new Error("exists"), { name: "AlreadyExistsException" });
    }
    this.identities.set(input.domain, {
      selector: input.selector,
      mailFrom: input.mailFromDomain,
      verified: false,
      tenant: input.tenant,
    });
  }
  async isOwnIdentity(domain: string) {
    return this.identities.has(domain) && !this.foreign.has(domain);
  }
  async getDomainIdentity(domain: string) {
    const i = this.identities.get(domain);
    if (!i) return { exists: false, verifiedForSending: false };
    return {
      exists: true,
      verifiedForSending: i.verified,
      dkimStatus: i.verified ? "SUCCESS" : "PENDING",
      mailFromStatus: i.verified ? "SUCCESS" : "PENDING",
    };
  }
  async deleteDomainIdentity(domain: string) {
    this.identities.delete(domain);
  }
  async ensureTenant(tenant: string) {
    this.tenants.add(tenant);
  }
  async associateIdentity(tenant: string, domain: string) {
    if (!this.tenants.has(tenant)) throw Object.assign(new Error("tenant not found"), { name: "NotFoundException" });
    const i = this.identities.get(domain);
    if (i) i.tenant = tenant;
  }
  verify(domain: string) {
    const i = this.identities.get(domain);
    if (i) i.verified = true;
  }
}

export class MemoryBus implements Bus {
  published: EventRecord[] = [];
  onPublish?: (events: EventRecord[]) => Promise<void>;
  async publish(events: EventRecord[]) {
    this.published.push(...events);
    if (this.onPublish) await this.onPublish(events);
  }
}

export class MemoryLimiter implements RateLimiter {
  counts = new Map<string, { n: number; resetAt: number }>();
  constructor(private now: () => number = () => Date.now()) {}
  async hit(key: string, limit: number, windowSec: number) {
    const t = this.now();
    const c = this.counts.get(key);
    if (!c || c.resetAt <= t) {
      this.counts.set(key, { n: 1, resetAt: t + windowSec * 1000 });
      return { allowed: true, retryAfterSec: 0 };
    }
    c.n++;
    return c.n <= limit
      ? { allowed: true, retryAfterSec: 0 }
      : { allowed: false, retryAfterSec: Math.max(1, Math.ceil((c.resetAt - t) / 1000)) };
  }
}

export class MemoryDns implements Dns {
  mx = new Map<string, { exchange: string; priority: number }[]>();
  async resolveMx(name: string) {
    return this.mx.get(name) ?? [];
  }
}

export class MemoryWs implements WsGateway {
  conns = new Map<string, WsConnection>();
  posted: { connectionId: string; data: any }[] = [];
  gone = new Set<string>();
  async save(c: WsConnection) {
    this.conns.set(c.connection_id, c);
  }
  async get(id: string) {
    return this.conns.get(id) ?? null;
  }
  async remove(id: string) {
    this.conns.delete(id);
  }
  async listByOrg(orgId: string) {
    return [...this.conns.values()].filter((c) => c.org_id === orgId);
  }
  async post(connectionId: string, data: unknown) {
    if (this.gone.has(connectionId)) return false;
    this.posted.push({ connectionId, data });
    return true;
  }
}
