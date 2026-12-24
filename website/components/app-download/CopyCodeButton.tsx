"use client";

import { useState } from "react";

/** Copies [text] and says so; without clipboard access it says to copy by hand. */
export default function CopyCodeButton({ text, className }: { text: string; className?: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <button type="button" onClick={copy} className={className}>
      <span aria-live="polite">
        {status === "copied" ? "Copied" : status === "failed" ? "Select the code to copy it" : "Copy code"}
      </span>
    </button>
  );
}
