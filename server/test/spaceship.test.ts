import { describe, expect, it } from "vitest";
import { relativeName, spaceshipItems } from "../src/domain/spaceship";

const records = [
  { type: "MX", name: "mail.mayank.getcustello.com", value: "feedback-smtp.ap-south-1.amazonses.com", priority: 10 },
  { type: "TXT", name: "mail.mayank.getcustello.com", value: "v=spf1 include:amazonses.com -all" },
  { type: "TXT", name: "rm1._domainkey.mayank.getcustello.com", value: "v=DKIM1; k=rsa; p=abc" },
  { type: "TXT", name: "_dmarc.mayank.getcustello.com", value: "v=DMARC1; p=reject; adkim=r; aspf=r" },
];

describe("Spaceship DNS items", () => {
  it("uses the host relative to the parent zone", () => {
    const items = spaceshipItems(records, "getcustello.com");
    expect(items[0]).toEqual({
      type: "MX",
      name: "mail.mayank",
      exchange: "feedback-smtp.ap-south-1.amazonses.com",
      preference: 10,
      ttl: 60,
    });
    expect(items[2]).toMatchObject({ type: "TXT", name: "rm1._domainkey.mayank", value: "v=DKIM1; k=rsa; p=abc" });
    expect(items[3]).toMatchObject({ name: "_dmarc.mayank" });
  });

  it("uses @ when the record is the zone itself", () => {
    expect(relativeName("getcustello.com", "getcustello.com")).toBe("@");
  });
});
