import { describe, expect, it } from "vitest";
import { encodePgArray, splitSql } from "../src/lib/db";
import { extractReplyHtml, extractReplyText } from "../src/inbound/replyExtract";
import { sign, verifySignature } from "../src/domain/webhooks";
import { canonicalRecipient, parseMailbox } from "../src/lib/addresses";
import { rejectedByLists } from "../src/domain/policy";
import { buildMime, replySubject, forwardSubject } from "../src/domain/mime";
import { newApiKey, sha256 } from "../src/lib/ids";
import { envelopeFromSesNotification } from "../src/inbound/process";
import { unwrapSesEvent } from "../src/domain/sesEvents";
import { inlineContentType } from "../src/domain/messages";

describe("sql helpers", () => {
  it("splits statements, keeping $$ function bodies and quoted semicolons intact", () => {
    const sql = `CREATE TABLE a (x text DEFAULT 'a;b'); -- comment; here
CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ UPDATE a SET x = 'y'; SELECT 1; $$;
INSERT INTO a VALUES ('z');`;
    const parts = splitSql(sql);
    expect(parts).toHaveLength(3);
    expect(parts[1]).toContain("SELECT 1; $$");
    expect(parts[0]).toContain("'a;b'");
  });

  it("encodes arrays as Postgres literals with escaping", () => {
    expect(encodePgArray(["a", 'b"c', "d\\e", null])).toBe('{"a","b\\"c","d\\\\e",NULL}');
  });
});

describe("reply extraction", () => {
  it("cuts Gmail-style quoted history", () => {
    const text = "Sounds good, see you then.\n\nOn Mon, 16 Nov 2026 at 10:00, Bot <bot@x.com> wrote:\n> Can we meet?\n> Thanks";
    expect(extractReplyText(text)).toBe("Sounds good, see you then.");
  });
  it("cuts Outlook headers and signatures", () => {
    expect(extractReplyText("Yes please\n-- \nJane\n")).toBe("Yes please");
    expect(extractReplyText("Approved.\n\nFrom: Bot <b@x.com>\nSent: Monday\nSubject: Re: x\n\nold text")).toBe("Approved.");
  });
  it("keeps the whole message when it is only a quote", () => {
    expect(extractReplyText("> quoted only")).toBe("> quoted only");
  });
  it("cuts HTML quotes", () => {
    expect(extractReplyHtml('<p>Hi</p><div class="gmail_quote">old</div>')).toBe("<p>Hi</p>");
  });
});

describe("webhook signatures (Standard Webhooks / Svix format)", () => {
  it("round-trips and rejects tampering and stale timestamps", () => {
    const secret = "whsec_" + Buffer.from("supersecretkey123").toString("base64");
    const now = 1_800_000_000;
    const body = JSON.stringify({ a: 1 });
    const headers = { "webhook-id": "msg_1", "webhook-timestamp": String(now), "webhook-signature": sign(secret, "msg_1", now, body) };
    expect(verifySignature(secret, headers, body, 300, now)).toBe(true);
    expect(verifySignature(secret, headers, body + " ", 300, now)).toBe(false);
    expect(verifySignature(secret, headers, body, 300, now + 1000)).toBe(false);
  });
});

describe("addresses and policy", () => {
  it("parses display-name mailboxes and strips sub-addressing for routing", () => {
    expect(parseMailbox('"Jane Doe" <Jane@Example.COM>')).toEqual({ name: "Jane Doe", address: "jane@example.com" });
    expect(canonicalRecipient("Bot+Orders@agents.x.com")).toBe("bot@agents.x.com");
    expect(() => parseMailbox("not-an-email")).toThrow();
  });
  it("applies block lists, allow lists and domain matches", () => {
    const entries = [
      { list_type: "block" as const, entry: "bad.com" },
      { list_type: "allow" as const, entry: "good.com" },
      { list_type: "allow" as const, entry: "vip@other.com" },
    ];
    expect(rejectedByLists(["a@good.com", "b@sub.good.com", "c@bad.com", "vip@other.com", "x@other.com"], entries)).toEqual([
      "c@bad.com",
      "x@other.com",
    ]);
  });
});

describe("mime", () => {
  it("builds threaded MIME, omits Bcc and refuses reserved custom headers", async () => {
    const { raw, messageId } = await buildMime({
      from: "Bot <bot@a.com>", to: ["x@b.com"], cc: [], bcc: ["secret@c.com"], replyTo: [], subject: "Re: hi", text: "t",
      inReplyTo: "<p@b.com>", references: ["<r@b.com>", "<p@b.com>"], headers: { "X-Agent": "1", From: "evil@x.com" }, messageIdDomain: "a.com",
    });
    const s = raw.toString().replace(/\r\n[ \t]+/g, " "); // unfold folded headers
    expect(s).toContain(`Message-ID: ${messageId}`);
    expect(s).toContain("In-Reply-To: <p@b.com>");
    expect(s).toContain(`References: <r@b.com> <p@b.com> ${messageId}`);
    expect(s).toContain("X-Agent: 1");
    expect(s).not.toContain("secret@c.com");
    expect(s).not.toContain("evil@x.com");
  });
  it("names the configuration set and ignores a caller override", async () => {
    const { raw } = await buildMime({
      from: "Bot <bot@a.com>", to: ["x@b.com"], cc: [], bcc: [], replyTo: [], subject: "hi", text: "t",
      headers: { "X-SES-CONFIGURATION-SET": "other" }, configurationSet: "rabbitmail", messageIdDomain: "a.com",
    });
    const s = raw.toString().toLowerCase();
    expect(s).toContain("x-ses-configuration-set: rabbitmail");
    expect(s).not.toContain("x-ses-configuration-set: other");
  });
  it("prefixes subjects once", () => {
    expect(replySubject("Re: hi")).toBe("Re: hi");
    expect(replySubject("hi")).toBe("Re: hi");
    expect(forwardSubject("hi")).toBe("Fwd: hi");
  });
});

describe("ids", () => {
  it("issues rm_ keys and stores only a hash", () => {
    const k = newApiKey();
    expect(k.key).toMatch(/^rm_[A-Za-z0-9_-]{8}_[A-Za-z0-9_-]{32}$/);
    expect(k.hash).toBe(sha256(k.key));
  });
});

describe("SES payload parsing", () => {
  it("reads a receipt notification inside an SNS envelope", () => {
    const n = {
      notificationType: "Received",
      mail: { messageId: "abc", destination: ["a@x.com"] },
      receipt: {
        recipients: ["a@x.com"],
        spamVerdict: { status: "PASS" }, virusVerdict: { status: "PASS" }, spfVerdict: { status: "PASS" },
        dkimVerdict: { status: "GRAY" }, dmarcVerdict: { status: "FAIL" }, dmarcPolicy: "reject",
        action: { type: "S3", bucketName: "b", objectKey: "inbound/abc" },
      },
    };
    const env = envelopeFromSesNotification({ Type: "Notification", Message: JSON.stringify(n) });
    expect(env).toMatchObject({ sesMessageId: "abc", rawKey: "inbound/abc", verdicts: { dmarc: "FAIL", dmarcPolicy: "reject", dkim: "GRAY" } });
  });
  it("unwraps EventBridge SES events", () => {
    expect(unwrapSesEvent({ detail: { eventType: "Delivery", mail: { messageId: "m" } } })?.eventType).toBe("Delivery");
    expect(unwrapSesEvent({ foo: 1 })).toBeNull();
    const identityBounce = unwrapSesEvent({
      notificationType: "Bounce",
      mail: { messageId: "m1", tags: [{ name: "rm_message", value: "abc" }] },
    });
    expect(identityBounce?.eventType).toBe("Bounce");
    expect(identityBounce?.mail.tags?.rm_message).toEqual(["abc"]);
  });
});

describe("inline attachment types", () => {
  it("allows only raster images and PDF, using the extension only for generic types", () => {
    expect(inlineContentType({ content_type: "image/PNG", filename: "a.png" })).toBe("image/png");
    expect(inlineContentType({ content_type: "image/jpg", filename: null })).toBe("image/jpeg");
    expect(inlineContentType({ content_type: "application/pdf; name=x.pdf", filename: "x.pdf" })).toBe("application/pdf");
    expect(inlineContentType({ content_type: "application/octet-stream", filename: "scan.JPEG" })).toBe("image/jpeg");
    expect(inlineContentType({ content_type: null, filename: "doc.pdf" })).toBe("application/pdf");
    expect(inlineContentType({ content_type: "image/svg+xml", filename: "a.svg" })).toBeNull();
    expect(inlineContentType({ content_type: "text/html", filename: "a.png" })).toBeNull();
    expect(inlineContentType({ content_type: "application/octet-stream", filename: "a.svg" })).toBeNull();
    expect(inlineContentType({ content_type: "application/octet-stream", filename: "a.html" })).toBeNull();
    expect(inlineContentType({ content_type: "image/tiff", filename: "a.tiff" })).toBeNull();
  });
});
