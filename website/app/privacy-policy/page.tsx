import type { Metadata } from "next";

import PrivacyPolicy from "@/site-pages/PrivacyPolicy";
import { getSiteUrl } from "@/lib/site-url";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "Canonical public privacy policy for Saker mobile, web, and cloud-backed services.",
  alternates: {
    canonical: `${getSiteUrl()}/privacy-policy`,
  },
};

export default function PrivacyPolicyRoute() {
  return <PrivacyPolicy />;
}
