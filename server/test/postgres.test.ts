import { describe, expect, it } from "vitest";
import { postgresDb } from "../src/lib/postgres";

describe("Supabase connection string", () => {
  it("rejects the transaction pooler", () => {
    expect(() => postgresDb("postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres")).toThrow(
      /session pooler/,
    );
  });

  it("rejects the direct host on Render", () => {
    const prev = process.env.RENDER;
    process.env.RENDER = "true";
    try {
      expect(() => postgresDb("postgresql://postgres:secret@db.kpidyoetuwrcvycwgece.supabase.co:5432/postgres")).toThrow(
        /IPv6-only/,
      );
    } finally {
      if (prev === undefined) delete process.env.RENDER;
      else process.env.RENDER = prev;
    }
  });

  it("accepts the session pooler without connecting", () => {
    const db = postgresDb("postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres");
    expect(typeof db.query).toBe("function");
  });
});
