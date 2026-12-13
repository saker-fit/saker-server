"use client";

import { useState } from "react";

export default function CopyJoinCode({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(token);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="rounded-2xl border border-border-dark bg-transparent px-5 py-3 text-sm font-semibold text-white transition-colors hover:border-primary/50 hover:text-primary"
    >
      {copied ? "Join Code Copied" : "Copy Join Code"}
    </button>
  );
}
