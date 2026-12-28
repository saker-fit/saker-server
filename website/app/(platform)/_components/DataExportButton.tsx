"use client";

import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";

import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { addPhotos, readmeText } from "@/lib/data-export/photos";
import { ZipWriter } from "@/lib/data-export/zip";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

const FAILED = "Your data could not be exported right now. Try again later.";

function attachmentName(response: Response) {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const name = disposition.match(/filename="([^"]+)"/i)?.[1]?.trim();
  return (name || "saker-data.json").replace(/[\\/]/g, "-");
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** The data file, the account's photos and a README, as one ZIP. */
async function withPhotos(data: Blob, complete: boolean, onProgress: (done: number, total: number) => void) {
  const client = createSupabaseBrowserClient();
  const { data: auth } = await client.auth.getUser();
  if (!auth.user) throw new Error("signed_out");
  const zip = new ZipWriter();
  const now = new Date();
  await zip.add("saker-data.json", data, now);
  const photos = await addPhotos(client, auth.user.id, zip, onProgress);
  await zip.add("README.txt", new Blob([readmeText(photos, complete)]), now);
  return { file: zip.finish(), photos };
}

/**
 * "Download all my data": every record the account holds and its photos, as
 * one ZIP, or only the records as one JSON file. A partial file is downloaded too, and the message says so. The current
 * password is asked for first, every time.
 */
export default function DataExportButton({ className }: { className: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [includePhotos, setIncludePhotos] = useState(true);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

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
      const name = attachmentName(response);
      const complete = response.headers.get("X-Saker-Export-Status") === "complete";
      const partial = 'some of your data could not be read. Tables marked "failed" or "unavailable" in the file are missing; try again later.';
      if (!includePhotos) {
        save(blob, name);
        setConfirming(false);
        setResult({ ok: complete, message: complete ? "All your data downloaded, without photo files." : `Downloaded, but ${partial}` });
        return;
      }
      let bundle: Awaited<ReturnType<typeof withPhotos>>;
      try {
        bundle = await withPhotos(blob, complete, (done, total) => setProgress({ done, total }));
      } catch {
        // The records are already here; never lose them because of the photos.
        save(blob, name);
        setConfirming(false);
        setResult({ ok: false, message: "Your data downloaded, but your photos could not be added. Try again later to get them." });
        return;
      }
      save(bundle.file, name.replace(/\.json$/i, "") + ".zip");
      setConfirming(false);
      const { added, missing, unlisted } = bundle.photos;
      if (!complete) setResult({ ok: false, message: `Downloaded, but ${partial}` });
      else if (missing.length || unlisted.length) {
        setResult({ ok: false, message: "Downloaded, but some photos could not be read. README.txt in the file lists them; try again later." });
      } else {
        setResult({ ok: true, message: `All your data downloaded, with ${added === 1 ? "1 photo" : `${added} photos`}.` });
      }
    } catch {
      setResult({ ok: false, message: FAILED });
    } finally {
      setBusy(false);
      setProgress(null);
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
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={includePhotos}
              disabled={busy}
              onChange={(event) => setIncludePhotos(event.target.checked)}
              className="size-4"
            />
            Include my photos (one ZIP file)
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
      {progress && progress.total > 0 ? (
        <p role="status" className="text-sm text-zinc-300">
          Adding photos: {progress.done} of {progress.total}
        </p>
      ) : null}
      {result ? (
        <p role={result.ok ? "status" : "alert"} className={["text-sm", result.ok ? "text-emerald-200" : "text-amber-200"].join(" ")}>
          {result.message}
        </p>
      ) : null}
    </div>
  );
}
