import type { Metadata } from "next";
import { Landing } from "@/components/landing/landing";
import { HeroDemo } from "@/components/landing/hero-demo";

export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <Landing hero={<HeroDemo />} />;
}
