import type { Metadata } from "next";

import RefundPolicy from "@/site-pages/RefundPolicy";
import { getSiteUrl } from "@/lib/site-url";

export const metadata: Metadata = {
  title: "Refund Policy",
  description: "How refunds work for Saker purchases.",
  alternates: {
    canonical: `${getSiteUrl()}/refund-policy`,
  },
};

export default function RefundPolicyRoute() {
  return <RefundPolicy />;
}
