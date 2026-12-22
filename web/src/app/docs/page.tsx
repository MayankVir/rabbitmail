import type { Metadata } from "next";
import { DocPage } from "@/components/docs/doc-page";

export const metadata: Metadata = {
  title: "API and MCP docs · RabbitMail",
  description: "REST API and MCP reference for RabbitMail: domains, inboxes, sending, replies, webhooks, pods and metadata.",
};

export default function Page() {
  return <DocPage file="api-and-mcp.md" href="/docs" />;
}
