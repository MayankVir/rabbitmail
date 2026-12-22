import type { Metadata } from "next";
import { Landing } from "@/components/landing/landing";
import { HeroStack } from "@/components/landing/hero-stack";

export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <Landing hero={<HeroStack />} />;
}
