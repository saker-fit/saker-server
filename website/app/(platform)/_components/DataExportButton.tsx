"use client";

import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";

import TurnstileWidget from "@/components/auth/TurnstileWidget";

const FAILED = "Your data could not be exported right now. Try again later.";

function attachmentName(response: Response) {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const name = disposition.match(/filename="([^"]+)"/i)?.[1]?.trim();
  return (name || "saker-data.json").replace(/[\\/]/g, "-");
}

/**
 * "Download all my data": every record the account holds, as one JSON file.
 * A partial file is downloaded too, and the message says so. The current
 * password is asked for first, every time.
 */
export default function DataExportButton({ className }: { className: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch("/api/account/data-export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, captchaToken: captchaToken ?? undefined }),
      });
      setPassword("");
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
        setResult({ ok: false, message: typeof body?.error === "string" ? body.error : FAILED });
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachmentName(response);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setConfirming(false);
      const complete = response.headers.get("X-Saker-Export-Status") === "complete";
      setResult({
        ok: complete,
        message: complete
          ? "All your data downloaded. Uploaded photos are not included as files."
          : 'Downloaded, but some of your data could not be read. Tables marked "failed" or "unavailable" in the file are missing; try again later.',
      });
    } catch {
      setResult({ ok: false, message: FAILED });
    } finally {
      setBusy(false);
      // Turnstile tokens are single-use.
      setAttempt((count) => count + 1);
    }
  }

  return (
    <div className="space-y-2">
      {confirming ? (
        <form onSubmit={(event) => void download(event)} className="space-y-2">
          <label className="block text-sm text-zinc-300">
            Confirm your current password to download your data
            <input
              type="password"
              name="password"
              required
              autoComplete="current-password"
              maxLength={256}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1 block w-full max-w-sm rounded-md border border-white/10 bg-black/20 px-3 py-2 text-sm text-zinc-100"
            />
          </label>
          <TurnstileWidget onToken={setCaptchaToken} resetKey={attempt} />
          <button type="submit" disabled={busy || !password} className={className}>
            <Download className="size-4" aria-hidden="true" />
            {busy ? "Preparing…" : "Confirm and download"}
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className={className}>
          <Download className="size-4" aria-hidden="true" />
          Download all my data
        </button>
      )}
      {result ? (
        <p role={result.ok ? "status" : "alert"} className={["text-sm", result.ok ? "text-emerald-200" : "text-amber-200"].join(" ")}>
          {result.message}
        </p>
      ) : null}
    </div>
  );
}
