import { badRequest } from "./errors";

const ADDR_RE = /^[^\s@<>()",;:]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export interface Mailbox {
  name?: string;
  address: string;
}

/** Parse `addr`, `Name <addr>` or `"Name" <addr>`. Address is lowercased. */
export function parseMailbox(input: string): Mailbox {
  const s = input.trim();
  const m = s.match(/^(?:"?([^"<]*?)"?\s*)?<([^<>]+)>$/);
  const address = (m ? m[2] : s).trim().toLowerCase();
  const name = m?.[1]?.trim() || undefined;
  if (!ADDR_RE.test(address)) throw badRequest(`Invalid email address: ${input}`);
  return { name, address };
}

export function toList(v: string | string[] | undefined | null): string[] {
  if (v === undefined || v === null) return [];
  return (Array.isArray(v) ? v : [v]).filter((x) => x && x.trim());
}

export const formatMailbox = (m: Mailbox) => (m.name ? `"${m.name.replace(/"/g, "'")}" <${m.address}>` : m.address);

export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();

export function isValidDomain(d: string) {
  return DOMAIN_RE.test(d);
}

export function isValidLocalPart(u: string) {
  return /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(u) && !u.includes("..");
}

/** Strip +tag from the local part so a+x@d routes to a@d. */
export function canonicalRecipient(address: string): string {
  const a = address.toLowerCase();
  const at = a.lastIndexOf("@");
  const local = a.slice(0, at).split("+")[0];
  return `${local}@${a.slice(at + 1)}`;
}

export function uniqueAddresses(list: string[]): string[] {
  return [...new Set(list.map((x) => x.toLowerCase()))];
}
