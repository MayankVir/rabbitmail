import type { Services } from "../lib/services";
import type { Auth, OrgRow } from "./auth";
import { notFound } from "../lib/errors";

/** An org-level Auth for background jobs (scheduled sends, admin actions). */
export async function authForOrg(s: Services, orgId: string): Promise<Auth> {
  const org = await s.db.one<OrgRow>("SELECT * FROM organizations WHERE id = $1::uuid", [orgId]);
  if (!org) throw notFound("Organization");
  return { org, orgId: org.id, keyId: "system", podId: null, inboxId: null, inboxAddress: null };
}
