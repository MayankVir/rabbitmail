import type { Metadata } from "next";
import { Landing2 } from "@/components/landing2/landing";

// A redesign preview: kept out of search results until it replaces the home page.
export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  description:
    "Agentic inboxes on your own domains. Each AI agent gets its own address, threads and replies as webhooks. REST API and MCP server.",
  robots: { index: false, follow: true },
};

export default function Landing2Page() {
  return <Landing2 />;
}
