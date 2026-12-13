"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Copy, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { hasSupabaseBrowserEnv } from "@/lib/supabase/env";
import { PERMISSION_LABELS } from "@/lib/connect-ai/permission-labels";
type Family = "chatgpt" | "claude" | "local";
type Connection = {
  id: string;
  name: string;
  permissions: string[];
  created_at: string;
  host?: string | null;
  status?: "waiting" | "linked" | "verified" | "repair_required";
  verified_at?: string | null;
};
const ASSISTANTS: { family: Family; title: string; blurb: string }[] = [
  { family: "chatgpt", title: "ChatGPT", blurb: "Web, desktop and mobile apps" },
  { family: "claude", title: "Claude", blurb: "claude.ai, Claude Desktop and mobile" },
  { family: "local", title: "Other MCP client", blurb: "Claude Code, VS Code, Cursor and other local clients" },
];
const STATUS_LABELS = {
  waiting: "Finishing in your assistant",
  linked: "Connected",
  verified: "Read verified",
  repair_required: "Reconnect needed",
} as const;
/**
 * Connect AI when saker.fit is the authorization server: the assistant starts
 * the connection, and the athlete signs in with their normal Saker account on
 * the consent page. This page only explains that and manages connections.
 */
export default function ConnectAISaker({
  enabled,
  endpoint,
  embedded = false,
}: {
  enabled: boolean;
  endpoint: string;
  /** Compact layout for the Settings page (no page hero). */
  embedded?: boolean;
}) {
  const [family, setFamily] = useState<Family>("chatgpt");
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [loaded, setLoaded] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const sequence = useRef(0);
  async function refresh() {
    if (!enabled) return;
    const current = ++sequence.current;
    setLoading(true);
    setLoadError(false);
    try {
      const response = await fetch("/api/connect-ai", { cache: "no-store" });
      if (current !== sequence.current) return;
      if (response.status === 401) {
        setConnections([]);
        setSignedOut(true);
        setLoaded(true);
        return;
      }
      const data = await response.json();
      if (current !== sequence.current) return;
      if (!response.ok) throw new Error(data.error);
      setConnections(Array.isArray(data.connections) ? data.connections : []);
      setSignedOut(false);
      setLoaded(true);
    } catch {
      if (current === sequence.current) setLoadError(true);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
    if (!enabled || !hasSupabaseBrowserEnv()) return;
    const { data: { subscription } } = createSupabaseBrowserClient().auth.onAuthStateChange((event) => {
      // Every real auth event gets a fresh server decision; another owner's list is dropped first.
      if (event === "INITIAL_SESSION") return;
      setConnections([]);
      void refresh();
    });
    return () => subscription.unsubscribe();
  }, [enabled]);
  async function disconnect(id: string) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/connect-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disconnect", id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error.slice(0, 500) : "");
      setMessage("Disconnected. Further reads and changes are blocked.");
      await refresh();
    } catch (error) {
      setMessage((error instanceof Error && error.message) || "Saker may be waking up. Wait a minute, then retry.");
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
    } catch {
      setMessage("Select and copy the text shown instead.");
    }
  }
  const CopyButton = ({ value, id, label }: { value: string; id: string; label: string }) => (
    <button className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:bg-white/5" onClick={() => void copy(value, id)}>
      <Copy size={15} />
      {copied === id ? "Copied" : label}
    </button>
  );
  const assistant = ASSISTANTS.find((a) => a.family === family)!;
  const claudeCode = "claude mcp add --transport http saker " + endpoint;
  const signIn = "Saker's sign-in page opens. Sign in with your normal Saker account, choose what " + assistant.title + " may access, and choose Allow.";
  return (
    <div className={embedded ? "text-slate-100" : "mx-auto max-w-5xl px-6 py-12 md:py-20"}>
      {embedded ? (
        <>
          <h3 id="ai-connections-title" className="text-base font-semibold text-white">Connected assistants</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-400">
            Let ChatGPT, Claude or another assistant read your Saker training data and propose changes you approve in
            Saker. You only need your assistant account and your Saker account.
          </p>
        </>
      ) : (
        <>
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-400/10 px-3 py-1 text-xs font-medium text-blue-200">
            <Sparkles size={14} /> Your training. A new perspective.
          </div>
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">Connect AI</h1>
          <p className="mt-4 max-w-2xl text-lg leading-relaxed text-slate-400">
            Let ChatGPT, Claude or another assistant read your Saker training data and propose changes you approve in
            Saker. You only need your assistant account and your Saker account.
          </p>
        </>
      )}
      {message && (
        <p role="status" className="mt-6 rounded-xl border border-blue-400/20 bg-blue-400/10 p-4 text-sm text-blue-100">{message}</p>
      )}
      <div className={(embedded ? "mt-5" : "mt-10") + " grid gap-3 sm:grid-cols-3"} role="radiogroup" aria-label="AI assistant">
        {ASSISTANTS.map((a) => (
          <button
            key={a.family}
            role="radio"
            aria-checked={family === a.family}
            onClick={() => { setFamily(a.family); setCopied(null); }}
            className={"rounded-2xl border p-5 text-left transition " + (family === a.family ? "border-blue-400/60 bg-[#101d2c]" : "border-white/10 bg-white/[0.03] hover:border-white/25")}
          >
            <span className="block font-semibold">{a.title}</span>
            <span className="mt-1 block text-xs text-slate-400">{a.blurb}</span>
          </button>
        ))}
      </div>
      <section className="mt-6 rounded-2xl border border-blue-400/20 bg-[#101d2c] p-7" aria-labelledby="add-title">
        <h2 id="add-title" className="text-lg font-semibold">Add Saker in {assistant.title}</h2>
        {!enabled ? (
          <p className="mt-4 text-sm text-slate-300" role="status">Connect AI is being set up and is not available yet.</p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <code className="break-all rounded-lg bg-white/5 px-4 py-3 text-sm text-blue-200">{endpoint}</code>
              <CopyButton value={endpoint} id={"address-" + family} label="Copy URL" />
            </div>
            {family === "chatgpt" ? (
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>In ChatGPT, open Settings → Security and login and turn on Developer mode (shown on plans that allow custom connectors).</li>
                <li>Open Plugins (Apps or Connectors on some plans) and choose to add an MCP server.</li>
                <li>Name it Saker, paste the URL above and choose OAuth. Leave the client ID and secret empty; ChatGPT registers itself.</li>
                <li>Create it. {signIn}</li>
                <li>In a new chat, turn on Saker from the tools menu.</li>
              </ol>
            ) : family === "claude" ? (
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>On claude.ai, open Settings → Connectors. On Team and Enterprise plans an owner adds it under Organization settings → Connectors.</li>
                <li>Choose Add custom connector, name it Saker and paste the URL above. Leave the advanced OAuth fields empty.</li>
                <li>Choose Add, then Connect. {signIn}</li>
                <li>Claude Desktop and the mobile apps use the same connector. In a chat, turn on Saker from the tools menu.</li>
              </ol>
            ) : (
              <>
                <p className="mt-5 text-sm text-slate-300">Claude Code:</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <code className="break-all rounded-lg bg-white/5 px-4 py-3 text-sm text-blue-200">{claudeCode}</code>
                  <CopyButton value={claudeCode} id="claude-code" label="Copy command" />
                </div>
                <p className="mt-2 text-sm text-slate-400">Then run /mcp, choose saker and Authenticate. {signIn}</p>
                <p className="mt-4 text-sm text-slate-300">
                  Other clients: add a remote MCP server using Streamable HTTP and the URL above, with OAuth and automatic
                  (dynamic) client registration. The client must receive the sign-in on localhost or 127.0.0.1.
                </p>
              </>
            )}
            <p className="mt-5 text-xs leading-relaxed text-slate-400">
              Then ask {assistant.title}: “Read my Saker profile and tell me which permissions I granted.” To change
              permissions later, connect again from the assistant; Saker replaces that assistant&apos;s previous access.
            </p>
          </>
        )}
      </section>
      <section className="mt-10" aria-labelledby="connections-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="connections-title" className="text-lg font-semibold">Your connections</h2>
          {enabled && !signedOut && (
            <button className="inline-flex items-center gap-2 text-sm text-blue-300 disabled:opacity-50" disabled={loading} onClick={() => void refresh()}>
              <RefreshCw size={14} /> Refresh
            </button>
          )}
        </div>
        {!enabled ? null : signedOut ? (
          <p className="mt-3 text-sm text-slate-300">
            <Link className="text-blue-300 underline" href="/login?next=%2Fconnect-ai">Sign in to Saker</Link> to see or
            disconnect your assistants.
          </p>
        ) : loading && !loaded ? (
          <p className="mt-3 text-sm text-slate-400">Loading connections…</p>
        ) : loadError ? (
          <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/5 p-5 text-sm text-slate-300">
            <p role="status">
              Saker is waking up. The service may be starting after being idle, so we could not check your connections
              yet. Wait a moment, then try again.
            </p>
            <button className="mt-3 rounded-lg border border-white/20 px-4 py-2 text-slate-200 hover:bg-white/5" disabled={loading} onClick={() => void refresh()}>
              {loading ? "Checking…" : "Retry connections"}
            </button>
          </div>
        ) : connections.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">No active AI connections.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {connections.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 p-5">
                <div>
                  <p className="font-medium">
                    {c.name}
                    {c.host && <span className="ml-2 text-sm font-normal text-slate-400">{c.host}</span>}
                    <span className={"ml-2 text-xs " + (c.status === "repair_required" ? "text-amber-200" : "text-emerald-300")}>
                      {STATUS_LABELS[c.status ?? "linked"]}
                    </span>
                  </p>
                  {c.status === "repair_required" && (
                    <p className="mt-2 text-sm text-amber-200">This connection can no longer authorize. Disconnect it, then add Saker again in your assistant.</p>
                  )}
                  {c.verified_at && (
                    <p className="mt-2 text-xs text-slate-400">A read succeeded at {new Date(c.verified_at).toLocaleString()}.</p>
                  )}
                  <p className="mt-1 text-sm text-slate-400">
                    Connected {new Date(c.created_at).toLocaleDateString()}. Granted:{" "}
                    {c.permissions.map((p) => PERMISSION_LABELS[p] ?? p).join(", ")}
                  </p>
                </div>
                <button
                  disabled={busy}
                  onClick={() => void disconnect(c.id)}
                  className="rounded-lg border border-white/20 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-50"
                >
                  Disconnect
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      <div className="mt-6 rounded-xl border border-white/10 p-5 text-sm leading-relaxed text-slate-400">
        <ShieldCheck className="mb-2 text-blue-300" size={22} />
        Read access is the default. An assistant never receives your Saker password or account session, and it can
        never post socially, change account settings or credentials, or delete your account. Every change it proposes
        opens a Saker review page, and nothing is written until you approve it there. Disconnect blocks future access.
        It cannot remove information already copied into your assistant. Review the{" "}
        <Link className="text-blue-300" href="/privacy-policy">privacy policy</Link> before sharing training data.
      </div>
    </div>
  );
}
