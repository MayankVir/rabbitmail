/**
 * After `cdk deploy`: register the shared domain with SES and create the first organization.
 *
 *   RM_API_URL=https://xxxx.execute-api.ap-south-1.amazonaws.com \
 *   RM_ADMIN_TOKEN=$(aws secretsmanager get-secret-value --secret-id <AdminTokenSecretArn> --query SecretString --output text) \
 *   npm run bootstrap:org -- "Acme Inc" startup
 *
 * Prints the DNS records to publish for the shared domain and the organization's first API key.
 */
const api = process.env.RM_API_URL?.replace(/\/$/, "");
const token = process.env.RM_ADMIN_TOKEN;
const [name = "My Organization", plan = "startup", email] = process.argv.slice(2);

if (!api || !token) {
  console.error("Set RM_API_URL and RM_ADMIN_TOKEN (see the comment at the top of this file).");
  process.exit(1);
}

async function call(path: string, body: unknown) {
  const res = await fetch(`${api}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} → ${res.status} ${JSON.stringify(data)}`);
  return data as any;
}

const domain = await call("/admin/shared-domain", {});
console.log(`\nShared domain ${domain.domain} (${domain.status}). Publish these records:\n`);
for (const r of domain.records) {
  console.log(`  ${r.type.padEnd(4)} ${r.name.padEnd(48)} ${r.priority !== undefined ? `${r.priority} ` : ""}${r.value}`);
}
const org = await call("/admin/organizations", { name, plan, email });
console.log(`\nOrganization "${org.organization.name}" (${org.organization.plan})`);
console.log(`API key: ${org.api_key}\n`);
console.log("Store the key now: only its hash is kept.");

export {};
