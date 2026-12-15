/**
 * HTTPS endpoint for the two SNS topics. SES cannot call the server directly.
 * Inbound mail is published to rabbitmail-inbound; delivery, bounce, and complaint
 * events are published to rabbitmail-events. Both topics use the same URL.
 */
import { createVerify } from "node:crypto";
import type { Services } from "../lib/services";
import { ApiError } from "../lib/errors";
import { envelopeFromSesNotification, processInbound } from "../inbound/process";
import { handleSesEvent, unwrapSesEvent } from "./sesEvents";

const INBOUND_TOPIC = process.env.RM_SNS_INBOUND_TOPIC ?? "arn:aws:sns:ap-south-1:568307822425:rabbitmail-inbound";
const EVENTS_TOPIC = process.env.RM_SNS_EVENTS_TOPIC ?? "arn:aws:sns:ap-south-1:568307822425:rabbitmail-events";

const CERT_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\/SimpleNotificationService-[A-Za-z0-9]+\.pem$/;
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

const certs = new Map<string, string>();

export function signingString(msg: Record<string, string | undefined>): string {
  const keys =
    msg.Type === "Notification"
      ? ["Message", "MessageId", ...(msg.Subject ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((k) => `${k}\n${msg[k] ?? ""}\n`).join("");
}

async function certificate(url: string): Promise<string> {
  if (!CERT_URL.test(url)) throw new ApiError(403, "invalid_sns_message", "SNS signing certificate URL is not from Amazon");
  const cached = certs.get(url);
  if (cached) return cached;
  const res = await fetch(url);
  if (!res.ok) throw new ApiError(403, "invalid_sns_message", "Could not fetch the SNS signing certificate");
  const pem = await res.text();
  certs.set(url, pem);
  return pem;
}

async function verify(msg: Record<string, string | undefined>) {
  const pem = await certificate(String(msg.SigningCertURL ?? ""));
  const algo = msg.SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";
  const ok = createVerify(algo).update(signingString(msg), "utf8").verify(pem, String(msg.Signature ?? ""), "base64");
  if (!ok) throw new ApiError(403, "invalid_sns_message", "SNS signature did not verify");
}

export async function handleSnsPost(s: Services, body: unknown) {
  const msg = body as Record<string, string | undefined> | null;
  if (!msg || typeof msg.Type !== "string" || typeof msg.TopicArn !== "string") {
    throw new ApiError(400, "validation_error", "Expected an SNS message");
  }
  if (msg.TopicArn !== INBOUND_TOPIC && msg.TopicArn !== EVENTS_TOPIC) {
    throw new ApiError(404, "not_found", "Unknown SNS topic");
  }
  await verify(msg);
  if (msg.Type === "SubscriptionConfirmation" || msg.Type === "UnsubscribeConfirmation") {
    const url = String(msg.SubscribeURL ?? "");
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }
    if (!SNS_HOST.test(host)) throw new ApiError(403, "invalid_sns_message", "SNS confirmation URL is not from Amazon");
    const res = await fetch(url);
    if (!res.ok) throw new ApiError(502, "sns_confirm_failed", "SNS confirmation request failed");
    return { ok: true, confirmed: msg.Type };
  }
  if (msg.Type !== "Notification") return { ok: true, ignored: msg.Type };
  let inner: unknown;
  try {
    inner = JSON.parse(String(msg.Message ?? ""));
  } catch {
    throw new ApiError(400, "validation_error", "SNS Message is not JSON");
  }
  if (msg.TopicArn === INBOUND_TOPIC) {
    const env = envelopeFromSesNotification(inner);
    if (!env) return { ok: true, ignored: "not_received" };
    return { ok: true, ...(await processInbound(s, env)) };
  }
  const event = unwrapSesEvent(inner);
  if (!event) return { ok: true, ignored: "not_ses_event" };
  return { ok: true, status: await handleSesEvent(s, event) };
}
