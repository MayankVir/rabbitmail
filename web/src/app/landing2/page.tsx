import type { Metadata } from "next";
import { Landing } from "@/components/landing/landing";
import { HeroGlobe } from "@/components/landing/hero-globe";

export const metadata: Metadata = {
  title: "RabbitMail: inboxes for AI agents",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <Landing hero={<HeroGlobe />} />;
}
