import type { Metadata } from "next";
import { connection } from "next/server";

import "@/app/globals.css";
import { appStoreSmartBanner } from "@/lib/app-download";
import { getSiteUrl } from "@/lib/site-url";

const smartBanner = appStoreSmartBanner();

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: "Saker",
    template: "%s | Saker",
  },
  description:
    "Saker is the training platform for hybrid athletes: log sessions on your phone, and plan and review your training on the web.",
  openGraph: {
    type: "website",
    siteName: "Saker",
    title: "Saker",
    description:
      "Log sessions on mobile, build plans on the web, and manage official events securely on saker.fit.",
  },
  ...(smartBanner ? { itunes: smartBanner } : {}),
  twitter: {
    card: "summary_large_image",
    title: "Saker",
    description:
      "Log sessions on mobile, build plans on the web, and manage official events securely on saker.fit.",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await connection();

  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
