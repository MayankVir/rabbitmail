/** Builds the AWS-backed Services once per Lambda container. */
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { dataApiDriver } from "../lib/db";
import { postgresDb } from "../lib/postgres";
import { ApiGatewayWs, DynamoLimiter, EventBridgeBus, NodeDns, S3Blob, SesMailer } from "../lib/aws";
import { configFromEnv, type Services } from "../lib/services";
import type { WsGateway } from "../lib/services";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env ${k}`);
  return v;
};

let cached: Services | null = null;

export function getServices(): Services {
  if (cached) return cached;
  const config = configFromEnv();
  const ws: WsGateway = process.env.RM_WS_ENDPOINT
    ? new ApiGatewayWs(env("RM_WS_TABLE"), process.env.RM_WS_ENDPOINT)
    : {
        save: async () => undefined,
        get: async () => null,
        remove: async () => undefined,
        listByOrg: async () => [],
        post: async () => true,
      };
  cached = {
    config,
    db: process.env.RM_DATABASE_URL?.trim()
      ? postgresDb(process.env.RM_DATABASE_URL.trim())
      : dataApiDriver({ resourceArn: env("RM_DB_CLUSTER_ARN"), secretArn: env("RM_DB_SECRET_ARN"), database: process.env.RM_DB_NAME ?? "rabbitmail" }),
    blob: new S3Blob(env("RM_BUCKET")),
    mailer: new SesMailer({
      region: config.region,
      accountId: env("RM_ACCOUNT_ID"),
      configSets: [config.configSetDefault, config.configSetTracked].filter(Boolean) as string[],
      sharedDomain: config.sharedDomain || undefined,
    }),
    bus: new EventBridgeBus(env("RM_EVENT_BUS")),
    limiter: new DynamoLimiter(env("RM_RATE_TABLE")),
    dns: new NodeDns(),
    ws,
    fetch: globalThis.fetch,
    now: () => new Date(),
    log: (level, msg, data) => console[level === "info" ? "log" : level](JSON.stringify({ level, msg, ...data })),
  };
  return cached;
}

let adminToken: string | null = null;
export async function getAdminToken(): Promise<string | undefined> {
  if (adminToken) return adminToken;
  const arn = process.env.RM_ADMIN_SECRET_ARN;
  if (!arn) return undefined;
  const r = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: arn }));
  adminToken = r.SecretString ?? null;
  return adminToken ?? undefined;
}
