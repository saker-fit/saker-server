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
    "Saker is a free fitness app for lifting, cardio, food and training plans, with a web builder. No ads, no paywall on tracking.",
  openGraph: {
    type: "website",
    siteName: "Saker",
    title: "Saker",
    description:
      "Log lifting, cardio and food on your phone, and build training plans on the web. Free, with no ads.",
  },
  ...(smartBanner ? { itunes: smartBanner } : {}),
  twitter: {
    card: "summary_large_image",
    title: "Saker",
    description:
      "Log lifting, cardio and food on your phone, and build training plans on the web. Free, with no ads.",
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
