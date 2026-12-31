/** AWS implementations of the service interfaces. */
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  SESv2Client,
  SendEmailCommand,
  CreateEmailIdentityCommand,
  PutEmailIdentityMailFromAttributesCommand,
  GetEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  CreateTenantCommand,
  CreateTenantResourceAssociationCommand,
} from "@aws-sdk/client-sesv2";
import { SESClient, SetIdentityNotificationTopicCommand, type NotificationType } from "@aws-sdk/client-ses";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  UpdateCommand,
  PutCommand,
  GetCommand,
  DeleteCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { resolveMx } from "node:dns/promises";
import type { Blob, Bus, Dns, EventRecord, Mailer, PresignOptions, RateLimiter, SendRawInput, WsConnection, WsGateway } from "./services";

/**
 * Bounce and complaint for every identity, a safety net for sends that miss the configuration set.
 * Deliveries come only from the configuration sets: an identity Delivery topic as well would report
 * every delivered email twice (the duplicate is dropped, but costs a lookup, an update and an insert).
 */
const EVENTS_TOPIC = process.env.RM_SNS_EVENTS_TOPIC ?? "arn:aws:sns:ap-south-1:568307822425:rabbitmail-events";
const IDENTITY_NOTIFICATIONS = ["Bounce", "Complaint"] as const satisfies readonly NotificationType[];

export class S3Blob implements Blob {
  constructor(private bucket: string, private s3 = new S3Client({})) {}
  async put(key: string, body: Buffer | string, contentType?: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async presign(key: string, expiresInSec: number, downloadName?: string, opts: PresignOptions = {}) {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: downloadName
        ? `${opts.inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        : undefined,
      ResponseContentType: opts.contentType,
    });
    return getSignedUrl(this.s3, cmd, { expiresIn: expiresInSec });
  }
  async delete(keys: string[]) {
    for (let i = 0; i < keys.length; i += 1000) {
      const chunk = keys.slice(i, i + 1000);
      if (!chunk.length) continue;
      await this.s3.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }),
      );
    }
  }
}

export class SesMailer implements Mailer {
  constructor(
    private opts: {
      region: string;
      accountId: string;
      configSets: string[];
      sharedDomain?: string;
      eventsTopicArn?: string;
    },
    // Adaptive retries: domain registration is rate limited (about 1/s) and must not fail halfway.
    private ses = new SESv2Client({ maxAttempts: 8, retryMode: "adaptive" }),
    private sesV1 = new SESClient({ maxAttempts: 8, retryMode: "adaptive" }),
  ) {}

  async sendRaw(input: SendRawInput) {
    const r = await this.ses.send(
      new SendEmailCommand({
        FromEmailAddress: input.from,
        Destination: { ToAddresses: input.to, CcAddresses: input.cc, BccAddresses: input.bcc },
        Content: { Raw: { Data: input.raw } },
        ...(input.configurationSet ? { ConfigurationSetName: input.configurationSet } : {}),
        EmailTags: Object.entries(input.tags).map(([Name, Value]) => ({ Name, Value })),
        TenantName: input.tenant,
      }),
    );
    return { sesMessageId: r.MessageId! };
  }

  async createDomainIdentity(input: {
    domain: string;
    selector: string;
    privateKeyBase64: string;
    mailFromDomain: string;
    configurationSet?: string;
    tenant?: string;
  }) {
    await this.ses.send(
      new CreateEmailIdentityCommand({
        EmailIdentity: input.domain,
        DkimSigningAttributes: { DomainSigningSelector: input.selector, DomainSigningPrivateKey: input.privateKeyBase64 },
        ConfigurationSetName: input.configurationSet,
        Tags: [{ Key: "rabbitmail", Value: "true" }],
      }),
    );
    try {
      await this.ses.send(
        new PutEmailIdentityMailFromAttributesCommand({
          EmailIdentity: input.domain,
          MailFromDomain: input.mailFromDomain,
          BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
        }),
      );
      if (input.tenant) await this.associate(input.tenant, this.identityArn(input.domain));
      await this.publishIdentityEvents(input.domain);
    } catch (e) {
      // Never leave a half-configured identity behind: it would block registering the domain again.
      await this.deleteDomainIdentity(input.domain).catch(() => undefined);
      throw e;
    }
  }

  /** True when the identity was created by RabbitMail (tagged at creation). */
  async isOwnIdentity(domain: string) {
    try {
      const r = await this.ses.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
      return (r.Tags ?? []).some((t) => t.Key === "rabbitmail" && t.Value === "true");
    } catch {
      return false;
    }
  }

  /** Publish bounces and complaints for every message from this domain (deliveries come from the configuration sets). */
  private async publishIdentityEvents(domain: string) {
    const topic = this.opts.eventsTopicArn ?? EVENTS_TOPIC;
    for (const NotificationType of IDENTITY_NOTIFICATIONS) {
      await this.sesV1.send(
        new SetIdentityNotificationTopicCommand({ Identity: domain, NotificationType, SnsTopic: topic }),
      );
    }
  }

  async getDomainIdentity(domain: string) {
    try {
      const r = await this.ses.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
      return {
        exists: true,
        verifiedForSending: !!r.VerifiedForSendingStatus,
        dkimStatus: r.DkimAttributes?.Status,
        mailFromStatus: r.MailFromAttributes?.MailFromDomainStatus,
      };
    } catch (e: any) {
      if (e?.name === "NotFoundException") return { exists: false, verifiedForSending: false };
      throw e;
    }
  }

  async deleteDomainIdentity(domain: string) {
    try {
      await this.ses.send(new DeleteEmailIdentityCommand({ EmailIdentity: domain }));
    } catch (e: any) {
      if (e?.name !== "NotFoundException") throw e;
    }
  }

  /** Create the SES tenant and attach the shared config sets and shared domain to it. */
  async ensureTenant(tenant: string) {
    try {
      await this.ses.send(new CreateTenantCommand({ TenantName: tenant }));
    } catch (e: any) {
      if (e?.name !== "AlreadyExistsException") throw e;
    }
    const arns = this.opts.configSets.map(
      (c) => `arn:aws:ses:${this.opts.region}:${this.opts.accountId}:configuration-set/${c}`,
    );
    if (this.opts.sharedDomain) arns.push(this.identityArn(this.opts.sharedDomain));
    for (const arn of arns) await this.associate(tenant, arn);
  }

  async associateIdentity(tenant: string, domain: string) {
    await this.associate(tenant, this.identityArn(domain));
  }

  private identityArn(domain: string) {
    return `arn:aws:ses:${this.opts.region}:${this.opts.accountId}:identity/${domain}`;
  }

  private async associate(tenant: string, arn: string) {
    // The SES control plane throttles at a few calls per second; back off and retry instead of failing.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.ses.send(new CreateTenantResourceAssociationCommand({ TenantName: tenant, ResourceArn: arn }));
        return;
      } catch (e: any) {
        if (e?.name === "AlreadyExistsException") return;
        const throttled = e?.name === "TooManyRequestsException" || /rate exceeded/i.test(String(e?.message));
        if (!throttled || attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
  }
}

/** Publishes event ids to EventBridge; consumers load the full event from the database. */
export class EventBridgeBus implements Bus {
  constructor(private busName: string, private eb = new EventBridgeClient({})) {}
  async publish(events: EventRecord[]) {
    for (let i = 0; i < events.length; i += 10) {
      const chunk = events.slice(i, i + 10);
      const r = await this.eb.send(
        new PutEventsCommand({
          Entries: chunk.map((e) => ({
            EventBusName: this.busName,
            Source: "rabbitmail",
            DetailType: e.event_type,
            Detail: JSON.stringify({ event_id: e.id, org_id: e.org_id, event_type: e.event_type }),
          })),
        }),
      );
      if (r.FailedEntryCount) throw new Error(`EventBridge rejected ${r.FailedEntryCount} entries`);
    }
  }
}

export class DynamoLimiter implements RateLimiter {
  private doc: DynamoDBDocumentClient;
  constructor(private table: string, client = new DynamoDBClient({})) {
    this.doc = DynamoDBDocumentClient.from(client);
  }
  async hit(key: string, limit: number, windowSec: number) {
    const now = Date.now();
    const windowStart = Math.floor(now / 1000 / windowSec) * windowSec;
    const r = await this.doc.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk: `${key}#${windowStart}` },
        UpdateExpression: "ADD hits :one SET expires_at = if_not_exists(expires_at, :exp)",
        ExpressionAttributeValues: { ":one": 1, ":exp": windowStart + windowSec + 60 },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    const hits = Number(r.Attributes?.hits ?? 1);
    if (hits <= limit) return { allowed: true, retryAfterSec: 0 };
    return { allowed: false, retryAfterSec: Math.max(1, windowStart + windowSec - Math.floor(now / 1000)) };
  }
}

export class NodeDns implements Dns {
  async resolveMx(name: string) {
    try {
      return await resolveMx(name);
    } catch {
      return [];
    }
  }
}

export class ApiGatewayWs implements WsGateway {
  private doc: DynamoDBDocumentClient;
  private api: ApiGatewayManagementApiClient;
  constructor(private table: string, endpoint: string, client = new DynamoDBClient({})) {
    this.doc = DynamoDBDocumentClient.from(client);
    this.api = new ApiGatewayManagementApiClient({ endpoint });
  }
  async save(c: WsConnection) {
    await this.doc.send(
      new PutCommand({ TableName: this.table, Item: { ...c, expires_at: Math.floor(Date.now() / 1000) + 3 * 3600 } }),
    );
  }
  async get(id: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { connection_id: id } }));
    return (r.Item as WsConnection) ?? null;
  }
  async remove(id: string) {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { connection_id: id } }));
  }
  async listByOrg(orgId: string) {
    const out: WsConnection[] = [];
    let start: Record<string, any> | undefined;
    do {
      const r = await this.doc.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: "by_org",
          KeyConditionExpression: "org_id = :o",
          ExpressionAttributeValues: { ":o": orgId },
          ExclusiveStartKey: start,
        }),
      );
      out.push(...((r.Items as WsConnection[]) ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }
  async post(connectionId: string, data: unknown) {
    try {
      await this.api.send(
        new PostToConnectionCommand({ ConnectionId: connectionId, Data: Buffer.from(JSON.stringify(data)) }),
      );
      return true;
    } catch (e: any) {
      if (e?.name === "GoneException" || e?.$metadata?.httpStatusCode === 410) return false;
      throw e;
    }
  }
}
