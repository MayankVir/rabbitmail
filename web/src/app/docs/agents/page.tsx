import type { Metadata } from "next";
import { DocPage } from "@/components/docs/doc-page";

export const metadata: Metadata = {
  title: "Guide for agents · RabbitMail docs",
  description: "How an AI agent should send, backfill and read back metadata and pods in RabbitMail.",
};

export default function Page() {
  return <DocPage file="metadata-for-agents.md" href="/docs/agents" />;
}
