import type { Db } from "./db";
import { dodoConfig, type DodoConfig } from "../domain/billing/dodo";

export interface PresignOptions {
  inline?: boolean;
  contentType?: string;
}

/** Object storage for raw MIME, parsed bodies and attachments. */
export interface Blob {
  put(key: string, body: Buffer | string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /**
   * Time-limited download URL. With a downloadName the response is sent as an attachment, or with
   * `inline` shown in the browser; `contentType` overrides the stored Content-Type of the response.
   */
  presign(key: string, expiresInSec: number, downloadName?: string, opts?: PresignOptions): Promise<string>;
  delete(keys: string[]): Promise<void>;
}

export interface SendRawInput {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  raw: Buffer;
  configurationSet?: string;
  tags: Record<string, string>;
  tenant?: string;
}

export interface DomainIdentityStatus {
  exists: boolean;
  verifiedForSending: boolean;
  dkimStatus?: string; // PENDING | SUCCESS | FAILED | TEMPORARY_FAILURE | NOT_STARTED
  mailFromStatus?: string; // PENDING | SUCCESS | FAILED | TEMPORARY_FAILURE
}

/** Thin wrapper over SES v2 so domain logic stays testable. */
export interface Mailer {
  sendRaw(input: SendRawInput): Promise<{ sesMessageId: string }>;
  createDomainIdentity(input: {
    domain: string;
    selector: string;
    privateKeyBase64: string;
    mailFromDomain: string;
    configurationSet?: string;
    tenant?: string;
  }): Promise<void>;
  getDomainIdentity(domain: string): Promise<DomainIdentityStatus>;
  deleteDomainIdentity(domain: string): Promise<void>;
  /** The identity exists and was created by RabbitMail. Optional: lets a leftover identity be recreated. */
  isOwnIdentity?(domain: string): Promise<boolean>;
  ensureTenant(tenant: string): Promise<void>;
  /** Attach an existing domain identity to a tenant. Idempotent. */
  associateIdentity(tenant: string, domain: string): Promise<void>;
}

/** A record from the events table (the transactional outbox). */
export interface EventRecord {
  id: string;
  org_id: string;
  pod_id: string | null;
  inbox_id: string | null;
  event_type: string;
  payload: Record<string, any>;
  created_at: string;
}

export interface Bus {
  publish(events: EventRecord[]): Promise<void>;
}

export interface RateLimiter {
  /** Count one hit against key; allowed=false once limit is exceeded within the window. */
  hit(key: string, limit: number, windowSec: number): Promise<{ allowed: boolean; retryAfterSec: number }>;
}

export interface Dns {
  resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
}

export interface WsConnection {
  connection_id: string;
  org_id: string;
  pod_id?: string | null;
  inbox_id?: string | null; // key scope, address
  subscriptions: { inbox_ids?: string[]; pod_ids?: string[]; event_types?: string[] } | null;
  connected_at: string;
}

export interface WsGateway {
  save(conn: WsConnection): Promise<void>;
  get(connectionId: string): Promise<WsConnection | null>;
  remove(connectionId: string): Promise<void>;
  listByOrg(orgId: string): Promise<WsConnection[]>;
  /** Returns false when the connection is gone. */
  post(connectionId: string, data: unknown): Promise<boolean>;
}

/** null means unlimited. These are soft limits enforced by our code, below the SES account quotas. */
export interface Plan {
  dailySend: number | null;
  monthlySend: number | null;
  /** Emails per second, per organization. */
  sendPerSecond: number | null;
  inboxes: number | null;
  /** Inboxes on any single domain. */
  inboxesPerDomain: number | null;
  domains: number | null;
  pods: number | null;
  apiRps: number;
  /** Stored mail, in GB. */
  storageGb: number | null;
}

export interface Config {
  stage: string;
  region: string;
  /** Domain every org can create inboxes on, e.g. "rabbitmail.dev". Empty until configured. */
  sharedDomain: string;
  configSetDefault?: string;
  configSetTracked?: string;
  /** Host SES puts in rewritten Message-IDs, e.g. ap-south-1.amazonses.com. */
  sesMessageIdDomain: string;
  sesTenantsEnabled: boolean;
  plans: Record<string, Plan>;
  /** Dodo Payments; null when RM_DODO_API_KEY is not set. */
  billing: DodoConfig | null;
  /** Our own suspension thresholds, kept below SES's account-level review rates (5% / 0.1%). */
  reputation: {
    windowHours: number;
    bounce: { minSent: number; rate: number };
    complaint: { minSent: number; rate: number };
  };
  /**
   * Per-domain reputation. Every domain is judged on its own: bounce-rate warnings are emailed
   * as each `alertRates` threshold is crossed, and the domain's sending is suspended at `banRate`.
   */
  domainReputation: {
    windowHours: number;
    minSent: number;
    alertRates: number[];
    banRate: number;
    complaint: { minSent: number; rate: number };
  };
  maxMessageBytes: number;
  webhookTimeoutMs: number;
  requireHttpsWebhooks: boolean;
  inlineBodyLimitBytes: number;
}

export interface Services {
  config: Config;
  db: Db;
  blob: Blob;
  mailer: Mailer;
  bus: Bus;
  limiter: RateLimiter;
  dns: Dns;
  ws: WsGateway;
  fetch: typeof fetch;
  now(): Date;
  log(level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>): void;
}

/** First-start defaults. After that the plan_limits table is the source of truth (see domain/limits.ts). */
export const DEFAULT_PLANS: Record<string, Plan> = {
  free: { dailySend: 100, monthlySend: 3000, sendPerSecond: null, inboxes: 5, inboxesPerDomain: 5, domains: 1, pods: 1, apiRps: 20, storageGb: 3 },
  starter: { dailySend: 1000, monthlySend: 20000, sendPerSecond: null, inboxes: 100, inboxesPerDomain: 5, domains: 25, pods: 100, apiRps: 50, storageGb: 25 },
  pro: { dailySend: 2500, monthlySend: 50000, sendPerSecond: null, inboxes: 250, inboxesPerDomain: 5, domains: 50, pods: 250, apiRps: 100, storageGb: 50 },
  business: { dailySend: 5000, monthlySend: 100000, sendPerSecond: null, inboxes: 500, inboxesPerDomain: 5, domains: 100, pods: 500, apiRps: 150, storageGb: 100 },
  startup: { dailySend: 10000, monthlySend: null, sendPerSecond: null, inboxes: null, inboxesPerDomain: 5, domains: 150, pods: null, apiRps: 200, storageGb: 200 },
  enterprise: { dailySend: 40000, monthlySend: null, sendPerSecond: 10, inboxes: null, inboxesPerDomain: 50, domains: 100, pods: null, apiRps: 1000, storageGb: null },
};

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const region = env.AWS_REGION ?? env.RM_REGION ?? "ap-south-1";
  return {
    stage: env.RM_STAGE ?? "dev",
    region,
    sharedDomain: (env.RM_SHARED_DOMAIN ?? "").toLowerCase(),
    configSetDefault: env.RM_CONFIG_SET_DEFAULT || undefined,
    configSetTracked: env.RM_CONFIG_SET_TRACKED || undefined,
    sesMessageIdDomain:
      env.RM_SES_MESSAGE_ID_DOMAIN ?? (region === "us-east-1" ? "email.amazonses.com" : `${region}.amazonses.com`),
    sesTenantsEnabled: env.RM_SES_TENANTS === "true",
    plans: structuredClone(DEFAULT_PLANS),
    billing: dodoConfig(env),
    reputation: {
      windowHours: Number(env.RM_REP_WINDOW_HOURS ?? 24),
      bounce: { minSent: Number(env.RM_REP_BOUNCE_MIN_SENT ?? 100), rate: Number(env.RM_REP_BOUNCE_RATE ?? 0.04) },
      complaint: { minSent: Number(env.RM_REP_COMPLAINT_MIN_SENT ?? 500), rate: Number(env.RM_REP_COMPLAINT_RATE ?? 0.001) },
    },
    domainReputation: {
      windowHours: Number(env.RM_DOMAIN_REP_WINDOW_HOURS ?? 168),
      minSent: Number(env.RM_DOMAIN_REP_MIN_SENT ?? 50),
      alertRates: (env.RM_DOMAIN_REP_ALERT_RATES ?? "0.03,0.035,0.04,0.045").split(",").map(Number),
      banRate: Number(env.RM_DOMAIN_REP_BAN_RATE ?? 0.05),
      complaint: {
        minSent: Number(env.RM_DOMAIN_REP_COMPLAINT_MIN_SENT ?? 500),
        rate: Number(env.RM_DOMAIN_REP_COMPLAINT_RATE ?? 0.001),
      },
    },
    maxMessageBytes: 30 * 1024 * 1024,
    webhookTimeoutMs: 15000,
    requireHttpsWebhooks: env.RM_ALLOW_HTTP_WEBHOOKS !== "true",
    inlineBodyLimitBytes: 64 * 1024,
  };
}
