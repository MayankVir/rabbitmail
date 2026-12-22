import type { Metadata } from "next";
import { Landing } from "@/components/landing/landing";
import { HeroEnvelope } from "@/components/landing/hero-envelope";

export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <Landing hero={<HeroEnvelope />} />;
}
