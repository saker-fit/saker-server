"use client";

import type { ReactNode } from "react";

import { signOutAction } from "@/app/(platform)/actions";
import { clearAssistantBrowserData } from "@/lib/assistant/browser-data";

/** The sign-out form: clears the assistant's browser data, then signs out on the server. */
export default function SignOutForm({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <form action={signOutAction} onSubmit={() => clearAssistantBrowserData()} className={className}>
      {children}
    </form>
  );
}
