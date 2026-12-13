import type { Metadata } from "next";

import Support from "@/site-pages/Support";
import { getSiteUrl } from "@/lib/site-url";

export const metadata: Metadata = {
  title: "Support",
  description:
    "Get help with Saker: contact support, reset your password, delete your account or request a copy of your data.",
  alternates: {
    canonical: `${getSiteUrl()}/support`,
  },
};

export default function SupportRoute() {
  return <Support />;
}
