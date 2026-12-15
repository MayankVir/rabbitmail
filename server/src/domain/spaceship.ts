/**
 * Publish a domain's records into the Spaceship zone that owns it.
 * https://docs.spaceship.dev/#tag/DNS-records/operation/saveRecords
 */
import type { Services } from "../lib/services";
import { ApiError, unprocessable } from "../lib/errors";
import { type Auth } from "./auth";
import { domainRecords, getDomainRow } from "./domains";

const API = "https://spaceship.dev/api/v1";

type Rec = { type: string; name: string; value: string; priority?: number };

export function spaceshipItems(records: Rec[], zone: string) {
  return records.map((r) => {
    const name = relativeName(r.name, zone);
    if (r.type === "MX") return { type: "MX", name, exchange: r.value, preference: r.priority ?? 10, ttl: 60 };
    return { type: r.type, name, value: r.value, ttl: 60 };
  });
}

export function relativeName(fqdn: string, zone: string): string {
  const host = fqdn.toLowerCase().replace(/\.$/, "");
  const z = zone.toLowerCase().replace(/\.$/, "");
  if (host === z) return "@";
  if (!host.endsWith(`.${z}`)) throw unprocessable("dns_zone_mismatch", `${fqdn} is not inside the Spaceship zone ${zone}`);
  return host.slice(0, -(z.length + 1));
}

function headers() {
  const key = process.env.SPACESHIP_API_KEY?.trim();
  const secret = process.env.SPACESHIP_API_SECRET?.trim();
  if (!key || !secret) {
    throw unprocessable(
      "spaceship_not_configured",
      "Spaceship API credentials are not set",
      "Set SPACESHIP_API_KEY and SPACESHIP_API_SECRET on the server.",
    );
  }
  return { "content-type": "application/json", "X-API-Key": key, "X-API-Secret": secret };
}

async function resolveZone(s: Services, domain: string, hdrs: Record<string, string>): Promise<string> {
  const configured = process.env.SPACESHIP_ZONE?.trim().toLowerCase();
  if (configured) {
    relativeName(domain, configured);
    return configured;
  }
  const res = await s.fetch(`${API}/domains?take=100`, { headers: hdrs });
  if (res.ok) {
    const body = (await res.json()) as { items?: { name?: string; unicodeName?: string }[] };
    const names = (body.items ?? []).map((d) => (d.unicodeName || d.name || "").toLowerCase()).filter(Boolean);
    const match = names.filter((n) => domain === n || domain.endsWith(`.${n}`)).sort((a, b) => b.length - a.length)[0];
    if (match) return match;
    throw unprocessable("spaceship_zone_not_found", `No Spaceship domain owns ${domain}`, "Register the parent domain at Spaceship, or set SPACESHIP_ZONE.");
  }
  const parts = domain.split(".");
  if (parts.length >= 3) return parts.slice(-2).join(".");
  return domain;
}

/** Write this domain's MX, SPF, DKIM and DMARC records. Does not touch unrelated rows in the zone. */
export async function publishDomainDns(s: Services, a: Auth, id: string) {
  const hdrs = headers();
  const d = await getDomainRow(s, a, id);
  const zone = await resolveZone(s, d.name, hdrs);
  const items = spaceshipItems(domainRecords(s.config.region, d) as Rec[], zone);
  const res = await s.fetch(`${API}/dns/records/${zone}`, { method: "PUT", headers: hdrs, body: JSON.stringify({ items }) });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new ApiError(502, "spaceship_error", `Spaceship rejected the DNS update (${res.status}): ${detail}`);
  }
  return { zone, count: items.length };
}
