import type { Metadata } from "next";
import { Landing2 } from "@/components/landing2/landing";

export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  description:
    "Agentic inboxes on your own domains. Each AI agent gets its own address, threads and replies as webhooks. REST API and MCP server.",
  openGraph: {
    title: "RabbitMail: inboxes for AI agents",
    description: "Give every agent its own inbox. Send, receive and follow up on your own domains.",
    url: "https://rabbitmail.cc",
    siteName: "RabbitMail",
    type: "website",
  },
};

export default function Home() {
  return <Landing2 />;
}
