import type { Metadata } from "next";
import { DocPage } from "@/components/docs/doc-page";

export const metadata: Metadata = {
  title: "Migrate from AgentMail · RabbitMail docs",
  description: "Move a whole AgentMail account to RabbitMail, every conversation included, and switch over without losing mail.",
};

export default function Page() {
  return <DocPage file="migrate-from-agentmail.md" href="/docs/migrate-from-agentmail" />;
}
