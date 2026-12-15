import { describe, expect, it } from "vitest";
import { handleSnsPost, signingString } from "../src/domain/sns";

describe("SNS", () => {
  it("signs a notification with the subject line when one is present", () => {
    const s = signingString({
      Type: "Notification",
      Message: "{\"eventType\":\"Delivery\"}",
      MessageId: "m1",
      Subject: "Amazon SES Email Event Notification",
      Timestamp: "2026-12-16T00:00:00.000Z",
      TopicArn: "arn:aws:sns:ap-south-1:568307822425:rabbitmail-events",
    });
    expect(s).toContain("Subject\nAmazon SES Email Event Notification\n");
    expect(s.endsWith("Type\nNotification\n")).toBe(true);
  });

  it("rejects a topic this server does not own", async () => {
    await expect(
      handleSnsPost({} as any, { Type: "Notification", TopicArn: "arn:aws:sns:ap-south-1:111:other", Message: "{}" }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
