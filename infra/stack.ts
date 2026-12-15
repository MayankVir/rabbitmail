/**
 * RabbitMail on AWS. No NAT, no Lambdas in a VPC: Lambdas reach Aurora through the RDS Data API.
 *
 *  API         CloudFront-less API Gateway HTTP API → Lambda (router)
 *  WebSockets  API Gateway WebSocket API → Lambda; connections in DynamoDB
 *  Sending     SES v2 (BYODKIM, custom MAIL FROM), config sets → default EventBridge bus → SQS → Lambda
 *  Receiving   SES receipt rule (catch-all) → S3 + SNS → SQS → Lambda
 *  Events      transactional outbox in Postgres → custom EventBridge bus → SQS → fan-out Lambda
 *  Data        Aurora PostgreSQL Serverless v2 (scales to 0), S3, DynamoDB (rate limits, WS)
 */
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import type { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as iam from "aws-cdk-lib/aws-iam";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as ddb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as sources from "aws-cdk-lib/aws-lambda-event-sources";
import * as logs from "aws-cdk-lib/aws-logs";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sesActions from "aws-cdk-lib/aws-ses-actions";
import * as secrets from "aws-cdk-lib/aws-secretsmanager";
import * as apigw from "aws-cdk-lib/aws-apigatewayv2";
import * as integrations from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cr from "aws-cdk-lib/custom-resources";
import * as triggers from "aws-cdk-lib/triggers";

export interface RabbitMailProps extends StackProps {
  stage: string;
  /** Domain for free inboxes, e.g. agents.example.com. Its MX must point at SES inbound. */
  sharedDomain: string;
  /** Activate our receipt rule set (only one rule set can be active per account and region). */
  activateReceiving?: boolean;
  sesTenants?: boolean;
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(ROOT, "src", "handlers", "index.ts");

export class RabbitMailStack extends Stack {
  constructor(scope: Construct, id: string, props: RabbitMailProps) {
    super(scope, id, props);
    const { stage } = props;
    const isProd = stage === "prod";
    const name = (s: string) => `rabbitmail-${stage}-${s}`;

    /* ------------------------------ data ------------------------------ */
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: "db", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 }],
    });

    const cluster = new rds.DatabaseCluster(this, "Db", {
      engine: rds.DatabaseClusterEngine.auroraPostgres({ version: rds.AuroraPostgresEngineVersion.VER_16_13 }),
      writer: rds.ClusterInstance.serverlessV2("writer"),
      serverlessV2MinCapacity: isProd ? 0.5 : 0, // 0 = auto-pause when idle
      serverlessV2MaxCapacity: isProd ? 16 : 4,
      enableDataApi: true,
      defaultDatabaseName: "rabbitmail",
      credentials: rds.Credentials.fromGeneratedSecret("rabbitmail"),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      storageEncrypted: true,
      removalPolicy: isProd ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      deletionProtection: isProd,
    });

    const bucket = new s3.Bucket(this, "Mail", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !isProd,
    });
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
        actions: ["s3:PutObject"],
        resources: [bucket.arnForObjects("inbound/*")],
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }),
    );

    const rateTable = new ddb.Table(this, "RateLimits", {
      partitionKey: { name: "pk", type: ddb.AttributeType.STRING },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expires_at",
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const wsTable = new ddb.Table(this, "WsConnections", {
      partitionKey: { name: "connection_id", type: ddb.AttributeType.STRING },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expires_at",
      removalPolicy: RemovalPolicy.DESTROY,
    });
    wsTable.addGlobalSecondaryIndex({ indexName: "by_org", partitionKey: { name: "org_id", type: ddb.AttributeType.STRING } });

    const adminSecret = new secrets.Secret(this, "AdminToken", {
      description: "RabbitMail admin API token (Authorization: Bearer <token> on /admin/*)",
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });

    /* ------------------------------ SES ------------------------------- */
    const bus = new events.EventBus(this, "Bus", { eventBusName: name("events") });
    const defaultBus = events.EventBus.fromEventBusName(this, "DefaultBus", "default");

    const configSet = (id: string, extra: ses.EmailSendingEvent[]) => {
      const cs = new ses.ConfigurationSet(this, id, { configurationSetName: name(id.toLowerCase()), reputationMetrics: true });
      cs.addEventDestination("ToEventBridge", {
        destination: ses.EventDestination.eventBus(defaultBus),
        events: [
          ses.EmailSendingEvent.SEND,
          ses.EmailSendingEvent.DELIVERY,
          ses.EmailSendingEvent.BOUNCE,
          ses.EmailSendingEvent.COMPLAINT,
          ses.EmailSendingEvent.REJECT,
          ses.EmailSendingEvent.DELIVERY_DELAY,
          ...extra,
        ],
      });
      return cs;
    };
    const csDefault = configSet("Default", []);
    const csTracked = configSet("Tracked", [ses.EmailSendingEvent.OPEN]); // SES inserts the pixel only here

    const inboundTopic = new sns.Topic(this, "InboundTopic");
    const ruleSet = new ses.ReceiptRuleSet(this, "Receiving", { receiptRuleSetName: name("receiving") });
    // No recipients filter = every domain verified in this account+region. Unknown recipients are
    // dropped by the inbound worker, so other projects' domains are never stored.
    ruleSet.addRule("CatchAll", {
      scanEnabled: true,
      tlsPolicy: ses.TlsPolicy.OPTIONAL,
      actions: [new sesActions.S3({ bucket, objectKeyPrefix: "inbound/", topic: inboundTopic })],
    });
    if (props.activateReceiving !== false) {
      new cr.AwsCustomResource(this, "ActivateRuleSet", {
        onUpdate: {
          service: "SES",
          action: "setActiveReceiptRuleSet",
          parameters: { RuleSetName: ruleSet.receiptRuleSetName },
          physicalResourceId: cr.PhysicalResourceId.of(`active-${ruleSet.receiptRuleSetName}`),
        },
        onDelete: { service: "SES", action: "setActiveReceiptRuleSet", parameters: {} },
        installLatestAwsSdk: false,
        policy: cr.AwsCustomResourcePolicy.fromStatements([
          new iam.PolicyStatement({ actions: ["ses:SetActiveReceiptRuleSet"], resources: ["*"] }),
        ]),
      }).node.addDependency(ruleSet);
    }

    /* ----------------------------- queues ----------------------------- */
    const queue = (id: string, visibility: Duration) => {
      const dlq = new sqs.Queue(this, `${id}Dlq`, { retentionPeriod: Duration.days(14), enforceSSL: true });
      return new sqs.Queue(this, id, {
        visibilityTimeout: visibility,
        enforceSSL: true,
        deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
      });
    };
    const inboundQueue = queue("InboundQueue", Duration.minutes(12));
    const sesEventsQueue = queue("SesEventsQueue", Duration.minutes(6));
    const fanoutQueue = queue("FanoutQueue", Duration.minutes(6));
    inboundTopic.addSubscription(new subs.SqsSubscription(inboundQueue));

    new events.Rule(this, "SesEventsRule", {
      eventBus: defaultBus,
      eventPattern: { source: ["aws.ses"], detail: { mail: { tags: { rm_message: [{ exists: true }] } } } as any },
      targets: [new targets.SqsQueue(sesEventsQueue)],
    });
    new events.Rule(this, "FanoutRule", {
      eventBus: bus,
      eventPattern: { source: ["rabbitmail"] },
      targets: [new targets.SqsQueue(fanoutQueue)],
    });

    /* ---------------------------- functions --------------------------- */
    const httpApi = new apigw.HttpApi(this, "Api", { apiName: name("api") });
    const wsApi = new apigw.WebSocketApi(this, "Ws", { apiName: name("ws") });
    const wsStage = new apigw.WebSocketStage(this, "WsStage", { webSocketApi: wsApi, stageName: "live", autoDeploy: true });
    const wsEndpoint = `https://${wsApi.apiId}.execute-api.${this.region}.amazonaws.com/${wsStage.stageName}`;

    const environment: Record<string, string> = {
      RM_STAGE: stage,
      RM_SHARED_DOMAIN: props.sharedDomain,
      RM_ACCOUNT_ID: this.account,
      RM_DB_CLUSTER_ARN: cluster.clusterArn,
      RM_DB_SECRET_ARN: cluster.secret!.secretArn,
      RM_DB_NAME: "rabbitmail",
      RM_BUCKET: bucket.bucketName,
      RM_EVENT_BUS: bus.eventBusName,
      RM_RATE_TABLE: rateTable.tableName,
      RM_WS_TABLE: wsTable.tableName,
      RM_WS_ENDPOINT: wsEndpoint,
      RM_CONFIG_SET_DEFAULT: csDefault.configurationSetName,
      RM_CONFIG_SET_TRACKED: csTracked.configurationSetName,
      RM_ADMIN_SECRET_ARN: adminSecret.secretArn,
      RM_SES_TENANTS: props.sesTenants ? "true" : "false",
      NODE_OPTIONS: "--enable-source-maps",
    };

    const fn = (id: string, handler: string, opts: { memory?: number; timeout?: Duration; copyMigrations?: boolean } = {}) => {
      const f = new nodejs.NodejsFunction(this, id, {
        entry: ENTRY,
        handler,
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: opts.memory ?? 512,
        timeout: opts.timeout ?? Duration.seconds(30),
        environment,
        logGroup: new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
        bundling: {
          format: nodejs.OutputFormat.CJS,
          target: "node22",
          minify: true,
          sourceMap: true,
          externalModules: [], // bundle the SDK: SES tenant APIs are newer than the runtime's copy
          commandHooks: opts.copyMigrations
            ? {
                beforeBundling: () => [],
                beforeInstall: () => [],
                afterBundling: (inputDir: string, outputDir: string) => [`cp -r ${inputDir}/db/migrations ${outputDir}/migrations`],
              }
            : undefined,
        },
        projectRoot: ROOT,
        depsLockFilePath: path.join(ROOT, "package-lock.json"),
      });
      cluster.grantDataApiAccess(f);
      bucket.grantReadWrite(f);
      rateTable.grantReadWriteData(f);
      wsTable.grantReadWriteData(f);
      bus.grantPutEventsTo(f);
      adminSecret.grantRead(f);
      wsStage.grantManagementApiAccess(f);
      f.addToRolePolicy(
        new iam.PolicyStatement({
          actions: [
            "ses:SendEmail",
            "ses:SendRawEmail",
            "ses:CreateEmailIdentity",
            "ses:DeleteEmailIdentity",
            "ses:GetEmailIdentity",
            "ses:PutEmailIdentityMailFromAttributes",
            "ses:TagResource",
            "ses:CreateTenant",
            "ses:CreateTenantResourceAssociation",
          ],
          resources: ["*"],
        }),
      );
      return f;
    };

    const apiFn = fn("ApiFn", "api", { memory: 1024, timeout: Duration.seconds(29) });
    const inboundFn = fn("InboundFn", "inbound", { memory: 1536, timeout: Duration.minutes(2) });
    const sesEventsFn = fn("SesEventsFn", "sesEvents", { timeout: Duration.minutes(1) });
    const fanoutFn = fn("FanoutFn", "fanout", { timeout: Duration.minutes(1) });
    const cronFn = fn("CronFn", "cron", { memory: 1024, timeout: Duration.minutes(5) });
    const wsFn = fn("WsFn", "ws");
    const migrateFn = fn("MigrateFn", "migrateHandler", { timeout: Duration.minutes(5), copyMigrations: true });

    httpApi.addRoutes({ path: "/{proxy+}", methods: [apigw.HttpMethod.ANY], integration: new integrations.HttpLambdaIntegration("ApiInt", apiFn) });
    const wsInt = new integrations.WebSocketLambdaIntegration("WsInt", wsFn);
    wsApi.addRoute("$connect", { integration: wsInt });
    wsApi.addRoute("$disconnect", { integration: wsInt });
    wsApi.addRoute("$default", { integration: wsInt });

    const sqsSource = (q: sqs.Queue, batchSize: number) =>
      new sources.SqsEventSource(q, { batchSize, reportBatchItemFailures: true, maxConcurrency: 20 });
    inboundFn.addEventSource(sqsSource(inboundQueue, 5));
    sesEventsFn.addEventSource(sqsSource(sesEventsQueue, 10));
    fanoutFn.addEventSource(sqsSource(fanoutQueue, 10));

    new events.Rule(this, "EveryMinute", {
      schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(cronFn, { event: events.RuleTargetInput.fromObject({ task: "minute" }) })],
    });
    new events.Rule(this, "Hourly", {
      schedule: events.Schedule.rate(Duration.hours(1)),
      targets: [new targets.LambdaFunction(cronFn, { event: events.RuleTargetInput.fromObject({ task: "hourly" }) })],
    });

    // Run migrations on every deploy that changes the migrate function (i.e. new SQL files).
    new triggers.Trigger(this, "Migrate", { handler: migrateFn, executeAfter: [cluster], executeOnHandlerChange: true, timeout: Duration.minutes(5) });

    /* ----------------------------- outputs ---------------------------- */
    new CfnOutput(this, "ApiUrl", { value: httpApi.apiEndpoint });
    new CfnOutput(this, "WsUrl", { value: wsStage.url });
    new CfnOutput(this, "AdminTokenSecretArn", { value: adminSecret.secretArn });
    new CfnOutput(this, "MailBucket", { value: bucket.bucketName });
    new CfnOutput(this, "ReceiptRuleSet", { value: ruleSet.receiptRuleSetName });
    new CfnOutput(this, "InboundMx", { value: `inbound-smtp.${this.region}.amazonaws.com` });
    new CfnOutput(this, "DbClusterArn", { value: cluster.clusterArn });
  }
}
