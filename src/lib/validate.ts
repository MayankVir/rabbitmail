import { z } from "zod";
import { badRequest } from "./errors";

export { z };

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    const errors = r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw badRequest(
      errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join("; "),
      "Check the request body against the API reference.",
      { errors },
    );
  }
  return r.data;
}

/** string | string[] → string[] */
export const addressList = z.union([z.string(), z.array(z.string())]).optional();

export const labelList = z.array(z.string().min(1).max(100).regex(/^[A-Za-z0-9._:\-/ ]+$/)).max(50);

export const clientId = z.string().min(1).max(256).optional();

/** Query-string helpers (all values arrive as strings). */
export function qInt(v: string | undefined, def: number, min: number, max: number, name: string): number {
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

export function qBool(v: string | undefined, def = false): boolean {
  if (v === undefined || v === "") return def;
  return v === "true" || v === "1";
}

/** Like qBool, but absent stays undefined so "not filtered" differs from "false". */
export function qOptBool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === "") return undefined;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  throw badRequest("Boolean query parameters must be true or false");
}

export function qDate(v: string | undefined, name: string): Date | undefined {
  if (v === undefined || v === "") return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(`${name} must be an ISO 8601 timestamp`);
  return d;
}

export function qList(v: string | string[] | undefined): string[] {
  if (v === undefined) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
}
