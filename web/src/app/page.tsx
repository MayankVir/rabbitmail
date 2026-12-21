import type { Metadata } from "next";
import { Landing } from "@/components/landing/landing";

export const metadata: Metadata = {
  title: "RabbitMail: email inboxes for AI agents",
  description:
    "Create real inboxes on your own domains, send and follow up, and get every reply as a webhook. REST API and MCP server for AI agents.",
  openGraph: {
    title: "RabbitMail: email inboxes for AI agents",
    description: "Give every agent its own inbox. Send, receive and follow up on your own domains.",
    url: "https://rabbitmail.io",
    siteName: "RabbitMail",
    type: "website",
  },
};

export default function Home() {
  return <Landing />;
}
