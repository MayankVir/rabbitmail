/** null means no limit. */
export interface PlanLimitValues {
  dailySend: number | null;
  monthlySend: number | null;
  sendPerSecond: number | null;
  inboxes: number | null;
  inboxesPerDomain: number | null;
  domains: number | null;
  pods: number | null;
  apiRps: number;
  /** Stored mail, in GB. */
  storageGb: number | null;
}

export interface PlanLimits extends PlanLimitValues {
  plan: string;
  updated_at: string | null;
}

export interface Organization {
  organization_id: string;
  name: string;
  plan: string;
  limits: PlanLimitValues;
  suspended_at: string | null;
  suspended_reason: string | null;
  inbox_count: number;
  domain_count: number;
  pod_count: number;
  contact_email: string | null;
  /** Caller's role: owner/admin/member/superadmin for console users, api_key for keys. */
  role?: string;
  created_at: string;
}

export interface Member {
  user_id: string;
  username: string;
  email: string | null;
  role: "owner" | "admin" | "member";
  joined_at: string;
}

export interface AdminOrganization {
  organization_id: string;
  name: string;
  plan: string;
  contact_email: string | null;
  suspended_at: string | null;
  suspended_reason: string | null;
  domain_count: number;
  inbox_count: number;
  member_count: number;
  api_key_count: number;
  /** Messages in the requested range (default: the last 24 hours). */
  sent: number;
  received: number;
  owners: string[];
  created_at: string;
}

export interface AdminUser {
  user_id: string;
  username: string;
  email: string | null;
  is_superadmin: boolean;
  last_login_at: string | null;
  created_at: string;
  organizations: { organization_id: string; name: string; role: string }[];
}

/** Free-form JSON from the customer's own system. */
export type Metadata = Record<string, unknown>;

export interface Inbox {
  inbox_id: string;
  email: string;
  pod_id: string | null;
  metadata?: Metadata;
  display_name: string | null;
  client_id: string | null;
  suspended_at: string | null;
  created_at: string;
  updated_at: string;
  /** Only on list responses. */
  last_sent_at?: string | null;
  last_sent_subject?: string | null;
  last_sent_to?: string[];
  last_received_at?: string | null;
}

export interface Attachment {
  attachment_id: string;
  filename: string | null;
  content_type: string | null;
  size: number;
  inline: boolean;
  content_id: string | null;
}

export interface Message {
  message_id: string;
  rfc_message_id: string;
  inbox_id: string;
  thread_id: string;
  pod_id: string | null;
  campaign_id?: string | null;
  lead_email?: string | null;
  metadata?: Metadata;
  direction: "inbound" | "outbound";
  labels: string[];
  status: string;
  delivery_status: string | null;
  from: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  reply_to: string[];
  subject: string | null;
  preview: string | null;
  text?: string | null;
  html?: string | null;
  extracted_text?: string | null;
  extracted_html?: string | null;
  attachments?: Attachment[];
  has_attachments: boolean;
  size: number;
  opened_at: string | null;
  authentication_results?: Record<string, string>;
  timestamp: string;
  created_at: string;
}

export interface Thread {
  thread_id: string;
  inbox_id: string;
  pod_id: string | null;
  campaign_id?: string | null;
  lead_email?: string | null;
  metadata?: Metadata;
  labels: string[];
  subject: string | null;
  preview: string | null;
  senders: string[];
  recipients: string[];
  message_count: number;
  size: number;
  has_attachments: boolean;
  last_message_id: string | null;
  /** Direction of the newest message; only on list responses. */
  last_direction?: "inbound" | "outbound" | null;
  /** Conversation shape: emails we sent, replies received (spam excluded), follow-ups before the first reply. */
  outbound_count?: number;
  inbound_count?: number;
  followup_count?: number;
  first_reply_at?: string | null;
  last_outbound_at?: string | null;
  timestamp: string;
  created_at: string;
  messages?: Message[];
}

export interface DnsRecord {
  purpose: string;
  type: string;
  name: string;
  value: string;
  priority?: number;
  status: string;
}

export interface Domain {
  domain_id: string;
  domain: string;
  pod_id: string | null;
  metadata?: Metadata;
  status: string;
  inbound_enabled: boolean;
  feedback_enabled: boolean;
  failure_reason: string | null;
  reputation?: { status: string; level: number; suspended_at: string | null; suspended_reason: string | null };
  records: DnsRecord[];
  /** Only on list responses. */
  inbox_count?: number;
  verified_at: string | null;
  created_at: string;
}

export interface Webhook {
  webhook_id: string;
  url: string;
  event_types: string[];
  pod_ids: string[];
  inbox_ids: string[];
  enabled: boolean;
  secret: string;
  client_id: string | null;
  disabled_reason: string | null;
  created_at: string;
}

export interface ApiKey {
  api_key_id: string;
  name: string;
  email: string | null;
  prefix: string;
  pod_id: string | null;
  inbox_id: string | null;
  last_used_at: string | null;
  created_at: string;
  api_key?: string;
}

export interface ActivityEvent {
  event_id: string;
  event_type: string;
  count: number;
  created_at: string;
  summary: string;
}

export interface WebhookDelivery {
  delivery_id: string;
  webhook_id: string;
  url: string;
  event_id: string | null;
  event_type: string | null;
  status: string;
  attempt: number;
  last_status_code: number | null;
  last_error: string | null;
  updated_at: string;
}

export interface Pod {
  pod_id: string;
  name: string | null;
  client_id: string | null;
  /** Normalized lead-source key the pod was created from. */
  source_id?: string | null;
  metadata?: Metadata;
  domain_count?: number;
  inbox_count?: number;
  thread_count?: number;
  suspended_at: string | null;
  created_at: string;
  updated_at?: string;
}

export interface ListEntry {
  entry_id: string;
  direction: "send" | "receive";
  type: "allow" | "block";
  entry: string;
  pod_id: string | null;
  inbox_id: string | null;
  reason: string | null;
  created_at: string;
}

export interface Suppression {
  address: string;
  reason: string;
  detail: string | null;
  created_at: string;
}

export interface Draft {
  draft_id: string;
  inbox_id: string;
  to: string[];
  cc: string[];
  subject: string | null;
  text: string | null;
  html: string | null;
  preview: string;
  labels: string[];
  send_at: string | null;
  send_status: string | null;
  send_error: string | null;
  updated_at: string;
}

export type Series<T> = Record<string, T[]>;
export interface Bucket {
  timestamp: string;
  count: number;
}
/** GET /metrics/summary: totals for one date range. bounce_rate counts hard bounces only. */
export interface Summary {
  start: string;
  end: string;
  counts: Record<string, number>;
  hard_bounces: number;
  bounce_rate: number | null;
  complaint_rate: number | null;
}
export interface RatePoint {
  timestamp: string;
  sent: number;
  rate: number | null;
}
export interface UsagePoint {
  timestamp: string;
  value: number;
}

export const WEBHOOK_EVENT_TYPES = [
  "message.received",
  "message.sent",
  "message.failed",
  "message.delivered",
  "message.bounced",
  "message.complained",
  "message.rejected",
  "message.opened",
  "domain.verified",
  "domain.reputation_alert",
  "domain.suspended",
] as const;

export type AddonKey = "sends" | "domains" | "storage";

export interface Billing {
  plan: string;
  /** False when our team manages the plan (enterprise). */
  self_serve: boolean;
  /** False until payments are set up on the server. */
  available: boolean;
  limits: PlanLimitValues;
  usage: { inboxes: number; domains: number; pods: number; sends_today: number; sends_month: number; storage_bytes: number };
  subscription: {
    status: string | null;
    plan: string | null;
    addons: Partial<Record<AddonKey, number>>;
    monthly_cents: number | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    scheduled_change: { plan: string | null; addons: Partial<Record<AddonKey, number>>; effective_at: string | null } | null;
    grace_ends_at: string | null;
  } | null;
  plans: { plan: string; name: string; price_cents: number; limits: PlanLimitValues }[];
  addons: { key: AddonKey; name: string; description: string; price_cents: number; max: number }[];
  free_limits: PlanLimitValues;
}
