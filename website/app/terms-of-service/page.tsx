import type { Metadata } from "next";

import TermsOfService from "@/site-pages/TermsOfService";
import { getSiteUrl } from "@/lib/site-url";

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Canonical public terms of service for Saker mobile, web, and cloud-backed services.",
  alternates: {
    canonical: `${getSiteUrl()}/terms-of-service`,
  },
};

export default function TermsOfServiceRoute() {
  return <TermsOfService />;
}
