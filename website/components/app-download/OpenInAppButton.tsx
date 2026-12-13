"use client";

import { useEffect, useState } from "react";

import { androidAppIntent } from "@/lib/app-links";

/**
 * "Open in the Saker app" for the page it is on. It renders only on Android,
 * where an intent link can hand the current address to the installed app.
 */
export default function OpenInAppButton({ className }: { className?: string }) {
  const [intent, setIntent] = useState("");
  useEffect(() => {
    if (/Android/i.test(navigator.userAgent)) setIntent(androidAppIntent(window.location.href));
  }, []);
  if (!intent) return null;
  return (
    <a href={intent} className={className}>
      Open in the Saker app
    </a>
  );
}
