"use client";
import { useState } from "react";

export type ConsentOption = { scope: string; label: string; detail: string; write: boolean; checked: boolean };
/**
 * Allow/Deny post to /oauth/decision with fetch, then navigate. A native form
 * post could not follow the redirect back to the assistant: the site CSP's
 * form-action 'self' also governs redirects after a form submission.
 */
export default function ConsentForm({
  requestId,
  family,
  readDetail,
  options,
}: {
  requestId: string;
  family: string;
  readDetail: string;
  options: ConsentOption[];
}) {
  const [chosen, setChosen] = useState(() => options.filter((o) => o.checked).map((o) => o.scope));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(decision: "approve" | "deny") {
    setBusy(true);
    setError("");
    try {
      const body = new URLSearchParams([["request", requestId], ["decision", decision], ...chosen.map((s) => ["permission", s] as [string, string])]);
      const response = await fetch("/oauth/decision", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: body.toString(),
      });
      const data = (await response.json()) as { location?: unknown; error?: unknown };
      if (typeof data.location === "string") {
        window.location.assign(data.location);
        return;
      }
      setError(typeof data.error === "string" ? data.error.slice(0, 500) : "Saker could not finish. Wait a minute, then try again.");
    } catch {
      setError("Saker may be waking up. Wait a minute, then try again.");
    }
    setBusy(false);
  }
  const button = "inline-flex flex-1 items-center justify-center rounded-xl px-5 py-3 text-sm font-semibold transition disabled:opacity-50";
  return (
    <form
      method="post"
      action="/oauth/decision"
      onSubmit={(e) => e.preventDefault()}
      className="mt-8 rounded-2xl border border-blue-400/20 bg-[#101d2c] p-7"
    >
      {error && (
        <p role="alert" className="mb-5 rounded-xl border border-amber-400/40 bg-amber-400/10 p-4 text-sm text-amber-100">{error}</p>
      )}
      <fieldset className="space-y-4" disabled={busy}>
        <legend className="text-sm font-medium text-slate-200">What {family} may access</legend>
        <label className="flex items-start gap-3 text-sm text-slate-300">
          <input type="checkbox" checked disabled className="mt-1" />
          <span>
            Training data (read)
            <span className="mt-1 block text-xs text-slate-400">{readDetail}</span>
          </span>
        </label>
        {options.map((p, index) => (
          <div key={p.scope}>
            {p.write && !options[index - 1]?.write && (
              <p className="mb-3 border-t border-white/10 pt-4 text-xs leading-relaxed text-slate-400">
                Changes are off unless you turn them on. Even then, every change is only a proposal: nothing is
                written until you approve it on a Saker review page.
              </p>
            )}
            <label className="flex items-start gap-3 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={chosen.includes(p.scope)}
                onChange={(e) => setChosen((now) => (e.target.checked ? [...now, p.scope] : now.filter((s) => s !== p.scope)))}
                className="mt-1"
              />
              <span>
                {p.write ? "Propose " + p.label.toLowerCase() : p.label}
                <span className="mt-1 block text-xs text-slate-400">
                  {p.detail}
                  {p.write ? " Each one needs your approval in Saker." : ""}
                </span>
              </span>
            </label>
          </div>
        ))}
      </fieldset>
      <div className="mt-7 flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => void decide("approve")} className={button + " bg-blue-500 text-white hover:bg-blue-400"}>
          {busy ? "Connecting…" : "Allow"}
        </button>
        <button type="button" disabled={busy} onClick={() => void decide("deny")} className={button + " border border-white/20 text-slate-200 hover:bg-white/5"}>
          Deny
        </button>
      </div>
    </form>
  );
}
