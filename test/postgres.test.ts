import { describe, expect, it } from "vitest";
import { postgresDb } from "../src/lib/postgres";

describe("Supabase connection string", () => {
  it("rejects the transaction pooler", () => {
    expect(() => postgresDb("postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres")).toThrow(
      /session pooler/,
    );
  });

  it("accepts the session pooler without connecting", () => {
    const db = postgresDb("postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres");
    expect(typeof db.query).toBe("function");
  });
});
