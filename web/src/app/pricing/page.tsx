import type { Metadata } from "next";
import { Nav } from "@/components/landing/nav";
import { Footer } from "@/components/landing/landing";
import { Pricing } from "@/components/landing/pricing";

export const metadata: Metadata = {
  title: "Pricing · RabbitMail",
  description: "Monthly plans for agent inboxes. Starter $12, Pro $24, Business $49, Startup $149. Unlimited receiving on every plan.",
  openGraph: {
    title: "RabbitMail pricing",
    description: "Monthly plans for agent inboxes, from $12. Unlimited receiving on every plan.",
    url: "https://rabbitmail.cc/pricing",
    siteName: "RabbitMail",
    type: "website",
  },
};

export default function PricingPage() {
  return (
    <div className="min-h-screen bg-[#fbfbfc] font-body text-ink antialiased selection:bg-air-blue selection:text-white">
      <div className="bg-night pb-4">
        <Nav />
        <div className="h-20" />
      </div>
      <main>
        <Pricing headingLevel="h1" className="pt-16 sm:pt-20" />
      </main>
      <Footer />
    </div>
  );
}
