import { App } from "aws-cdk-lib";
import { RabbitMailStack } from "./stack";

const app = new App();
const stage = app.node.tryGetContext("stage") ?? "dev";
const sharedDomain = (app.node.tryGetContext("sharedDomain") ?? process.env.RM_SHARED_DOMAIN ?? "").toLowerCase();
const region = app.node.tryGetContext("region") ?? process.env.CDK_DEFAULT_REGION ?? "ap-south-1";

new RabbitMailStack(app, `RabbitMail-${stage}`, {
  stage,
  sharedDomain,
  activateReceiving: app.node.tryGetContext("activateReceiving") !== "false",
  sesTenants: app.node.tryGetContext("sesTenants") === "true",
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region },
});
