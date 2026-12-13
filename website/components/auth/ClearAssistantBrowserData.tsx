"use client";

import { useEffect } from "react";

import { clearAssistantBrowserData } from "@/lib/assistant/browser-data";

/** Clears the assistant's browser data once mounted (after account deletion). */
export default function ClearAssistantBrowserData() {
  useEffect(() => {
    clearAssistantBrowserData();
  }, []);
  return null;
}
