"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { hasSupabaseBrowserEnv } from "@/lib/supabase/env";
import { BASE_READ_SCOPES } from "@/lib/mcp/access";
import { providerRefusalMessage } from "@/lib/connect-ai/link-errors";
import { OPTIONAL_PERMISSIONS, PERMISSION_LABELS } from "@/lib/connect-ai/permission-labels";
import {
  ArrowUpRight,
  Check,
  Copy,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
type Family = "chatgpt" | "claude" | "local";
export type LinkTarget = {
  id: string;
  family: Family;
  name: string;
  hosts: string[];
  registered: boolean;
};
type Connection = {
  id: string;
  name: string;
  permissions: string[];
  created_at: string;
  client_id?: string | null;
  family?: Family | null;
  host?: string | null;
  pending_until?: string | null;
  status?: "waiting" | "linked" | "verified" | "repair_required";
  verified_at?: string | null;
};
const ASSISTANTS: { family: Family; title: string; blurb: string }[] = [
  { family: "chatgpt", title: "ChatGPT", blurb: "Web, desktop and mobile apps" },
  { family: "claude", title: "Claude", blurb: "claude.ai, Claude Desktop and mobile" },
  { family: "local", title: "Other MCP client", blurb: "Claude Code, VS Code, Cursor and other local clients" },
];
const STATUS_LABELS = {
  waiting: "Waiting for assistant",
  linked: "Access linked",
  verified: "Read verified",
  repair_required: "Needs repair",
} as const;
const defaultPermissions = (available: readonly string[]) => [
  ...BASE_READ_SCOPES,
  ...(available.includes("health:read") ? ["health:read"] : []),
];
const familyOf = (targets: LinkTarget[], clientId?: string): Family =>
  targets.find((t) => t.id === clientId)?.family ?? targets[0]?.family ?? "chatgpt";
export default function ConnectAI({
  enabled,
  targets,
  endpoint,
  status,
  reason,
  initialClientId,
  embedded = false,
}: {
  enabled: boolean;
  targets: LinkTarget[];
  endpoint: string;
  status?: string;
  reason?: string;
  initialClientId?: string;
  /** Compact layout for the Settings page (no page hero). */
  embedded?: boolean;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [emailVerificationRequired,setEmailVerificationRequired] = useState(false);
  const [available, setAvailable] = useState<string[]>([...BASE_READ_SCOPES]);
  const ownerEpoch=useRef(0), refreshSequence=useRef(0);
  const ownerRef=useRef<string|null|undefined>(undefined);
  const pendingRequests=useRef(new Set<AbortController>());
  const [family, setFamily] = useState<Family>(familyOf(targets, initialClientId));
  const familyTargets = targets.filter((t) => t.family === family);
  const [targetId, setTargetId] = useState(
    targets.find((t) => t.id === initialClientId)?.id ?? familyTargets[0]?.id ?? "",
  );
  const target = familyTargets.find((t) => t.id === targetId) ?? familyTargets[0];
  const [permissions, setPermissions] = useState<string[]>(defaultPermissions([]));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const initialMessage = useRef("");
  const [message, setMessage] = useState(() => initialMessage.current = (
    status === "connected"
      ? initialClientId?.startsWith("pending:")
        ? "Saker is linked. Now add Saker in your assistant within 30 minutes, using the steps below."
        : "Account linked. Finish connecting in your AI assistant below."
      : status === "identity_email_unverified"
        ? "Verify the email for your AI connection login, then connect again with the same identity. Start Connect again, choose Forgot password on the AI login screen, and complete the email recovery if a verification email is unavailable."
      : status === "email_verification_required"
        ? "Verify ownership of your current Saker email before connecting AI. Your existing connections can still be listed or disconnected."
      : status === "link_expired"
        ? "This sign-in request expired or has already been used. Start a new connection and finish sign-in within 10 minutes."
        : status === "link_unavailable"
          ? "Saker or the sign-in service was temporarily unavailable. Wait a minute, then start a fresh connection with the same AI identity. Your previous links remain listed below."
        : status === "provider_refused"
          ? providerRefusalMessage(reason)
        : status === "link_failed"
          ? "The account could not be linked. If you recently changed your Saker password or email, sign out of Saker and sign in again before starting a fresh connection. Use the same AI identity as before, or disconnect its existing connection before changing access."
          : ""
  ));
  const failed = !!message && status !== undefined && status !== "connected" && message === initialMessage.current;
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Returning from sign-in reloads this page; move straight to the outcome so it never looks like a refresh.
    if (status && messageRef.current) {
      messageRef.current.scrollIntoView?.({ block: "center" });
      messageRef.current.focus();
    }
  }, [status]);
  const mine = connections.filter((c) => c.family === family);
  // A pending family link or a pre-registered client binds once; disconnect before replacing it.
  const blocking = target && connections.find((c) =>
    c.status !== "repair_required" &&
    (target.registered ? c.client_id === target.id : c.family === family && c.status === "waiting"),
  );
  const steps = [
    { label: "Signed in", done: enabled && loaded && !signedOut },
    { label: "Saker linked", done: mine.some((c) => c.status && c.status !== "repair_required") },
    { label: "Assistant added", done: mine.some((c) => c.status === "verified" || (c.status === "linked" && !!c.host)) },
    { label: "Test read passed", done: mine.some((c) => c.status === "verified") },
  ];
  function selectFamily(next: Family) {
    setFamily(next);
    setTargetId(targets.find((t) => t.family === next)?.id ?? "");
    setCopied(null);
  }
  function clearOwnerState() {
    ownerEpoch.current++;
    for(const controller of pendingRequests.current)controller.abort();
    pendingRequests.current.clear();
    setConnections([]);setPermissions(defaultPermissions(available));selectFamily(familyOf(targets));
    setCopied(null);setBusy(false);setMessage("");setLoadError(false);setEmailVerificationRequired(false);
  }
  async function refresh() {
    if (!enabled) return;
    const epoch=ownerEpoch.current,sequence=++refreshSequence.current;
    const controller=new AbortController();pendingRequests.current.add(controller);
    const current=()=>epoch===ownerEpoch.current && sequence===refreshSequence.current;
    setLoading(true);
    setLoadError(false);
    try {
      const response = await fetch("/api/connect-ai", { cache: "no-store",signal:controller.signal });
      if(!current())return;
      if (response.status === 401) {
        setConnections([]);setPermissions(defaultPermissions(available));setEmailVerificationRequired(false);
        setSignedOut(true);setLoaded(true);
        return;
      }
      const data = await response.json();
      if(!current())return;
      if(response.status===403 && data.code==="email_verification_required") {
        setEmailVerificationRequired(true);setSignedOut(false);setLoaded(true);return;
      }
      if (!response.ok) throw new Error(data.error);
      if(typeof data.owner==="string") {
        if(ownerRef.current!==undefined && ownerRef.current!==data.owner) {
          setConnections([]);selectFamily(familyOf(targets));setCopied(null);
        }
        ownerRef.current=data.owner;
      }
      const offered: string[] = Array.isArray(data.available_permissions) ? data.available_permissions : [...BASE_READ_SCOPES];
      setAvailable(offered);
      setPermissions((chosen) => {
        const kept = chosen.filter((p) => offered.includes(p));
        return loaded ? kept : defaultPermissions(offered);
      });
      setConnections(data.connections ?? []);
      setEmailVerificationRequired(data.email_ownership?.enforcement_required===true && data.email_ownership?.verified!==true);
      setSignedOut(false);setLoaded(true);
    } catch {
      if(current())setLoadError(true);
    } finally {
      pendingRequests.current.delete(controller);
      if(current())setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
    let unsubscribe: (()=>void)|undefined;
    if(enabled && hasSupabaseBrowserEnv()) {
      const {data:{subscription}}=createSupabaseBrowserClient().auth.onAuthStateChange((event,session)=>{
        // Persisted initial data is not authority. Every real auth event causes
        // a fresh HTTP decision; an actual owner change drops the old consent.
        if(event==="INITIAL_SESSION")return;
        const nextOwner=session?.user.id ?? null;
        if(nextOwner!==ownerRef.current)clearOwnerState();
        ownerRef.current=nextOwner;
        setLoading(true);
        void refresh();
      });
      unsubscribe=()=>subscription.unsubscribe();
    }
    return ()=>{ownerEpoch.current++;for(const controller of pendingRequests.current)controller.abort();pendingRequests.current.clear();unsubscribe?.();};
  }, [enabled]);
  async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const epoch=ownerEpoch.current;
    const controller=new AbortController();pendingRequests.current.add(controller);
    const current=()=>epoch===ownerEpoch.current;
    let actionError = "";
    try {
      const response = await fetch("/api/connect-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal:controller.signal,
      });
      const data = await response.json();
      if(!current())return null;
      if (!response.ok) {
        if (response.status === 401) {setSignedOut(true);setConnections([]);}
        if(response.status===403 && data.code==="email_verification_required")setEmailVerificationRequired(true);
        actionError = typeof data.error === "string" ? data.error.slice(0, 500) : "";
        throw new Error(data.error);
      }
      return data;
    } catch {
      if(current())setMessage(actionError || "Saker may be waking up. Wait a minute, then retry. Keep the same link or preview when retrying.");
      return null;
    } finally {
      pendingRequests.current.delete(controller);
    }
  }
  async function connect(clientId: string, chosen: string[]) {
    if(emailVerificationRequired)return;
    setBusy(true);setMessage("");
    const data = await post({ action: "connect", clientId, permissions: chosen });
    if (typeof data?.url === "string") {
      window.location.assign(data.url);
      return;
    }
    setBusy(false);
  }
  async function disconnect(id: string, repair?: Connection) {
    setBusy(true);setMessage("");
    const data = await post({ action: "disconnect", id });
    if (data && repair) {
      // Repair keeps the same consent; the fresh link replaces the broken binding.
      const fallback = targets.find((t) => t.family === (repair.family ?? family));
      if (fallback) return connect(fallback.id, repair.permissions.filter((p) => available.includes(p)));
    }
    if (data) {
      setMessage("Disconnected. Further reads and changes are blocked.");
      await refresh();
    }
    setBusy(false);
  }
  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
    } catch {
      setMessage("Select and copy the text shown instead.");
    }
  }
  const button =
    "inline-flex items-center justify-center gap-2 rounded-xl bg-blue-500 px-5 py-3 text-sm font-semibold text-white transition hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-50";
  const assistant = ASSISTANTS.find((a) => a.family === family)!;
  const CopyButton = ({ value, id, label }: { value: string; id: string; label: string }) => (
    <button className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:bg-white/5" onClick={() => void copy(value, id)}>
      <Copy size={15} />
      {copied === id ? "Copied" : label}
    </button>
  );
  const Address = () => (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <code className="break-all rounded-lg bg-white/5 px-4 py-3 text-sm text-blue-200">{endpoint}</code>
      <CopyButton value={endpoint} id={"address-" + family} label="Copy URL" />
    </div>
  );
  const claudeCode = "claude mcp add --transport http saker " + endpoint;
  return (
    <div className={embedded ? "text-slate-100" : "mx-auto max-w-5xl px-6 py-12 md:py-20"}>
      {embedded ? (
        <>
          <h3 id="ai-connections-title" className="text-base font-semibold text-white">Connected assistants</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-400">
            Let ChatGPT, Claude or another assistant read your Saker training data
            and propose changes you approve in Saker.
          </p>
        </>
      ) : (
        <>
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-400/10 px-3 py-1 text-xs font-medium text-blue-200">
            <Sparkles size={14} /> Your training. A new perspective.
          </div>
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">
            Connect AI
          </h1>
          <p className="mt-4 max-w-2xl text-lg leading-relaxed text-slate-400">
            Let ChatGPT, Claude or another assistant read your Saker training data
            and propose changes you approve in Saker.
          </p>
        </>
      )}
      <div className={(embedded ? "mt-5" : "mt-10") + " grid gap-3 sm:grid-cols-3"} role="radiogroup" aria-label="AI assistant">
        {ASSISTANTS.map((a) => (
          <button
            key={a.family}
            role="radio"
            aria-checked={family === a.family}
            onClick={() => selectFamily(a.family)}
            className={"rounded-2xl border p-5 text-left transition " + (family === a.family ? "border-blue-400/60 bg-[#101d2c]" : "border-white/10 bg-white/[0.03] hover:border-white/25")}
          >
            <span className="block font-semibold">{a.title}</span>
            <span className="mt-1 block text-xs text-slate-400">{a.blurb}</span>
          </button>
        ))}
      </div>
      <ol className="mt-6 grid gap-2 sm:grid-cols-4" aria-label="Setup progress">
        {steps.map((step, index) => (
          <li key={step.label} className={"flex items-center gap-2 rounded-xl border px-4 py-3 text-sm " + (step.done ? "border-emerald-400/30 text-emerald-200" : "border-white/10 text-slate-400")}>
            <span className={"flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs " + (step.done ? "bg-emerald-400/20" : "bg-white/5")}>
              {step.done ? <Check size={14} /> : index + 1}
            </span>
            {step.label}
            <span className="sr-only">{step.done ? " (done)" : " (to do)"}</span>
          </li>
        ))}
      </ol>
      {message && (
        <p
          ref={messageRef}
          tabIndex={-1}
          role={failed ? "alert" : "status"}
          className={"mt-6 rounded-xl border p-4 text-sm outline-none " + (failed
            ? "border-amber-400/40 bg-amber-400/10 text-amber-100"
            : "border-blue-400/20 bg-blue-400/10 text-blue-100")}
        >
          {failed && <span className="mb-1 block font-semibold text-amber-200">Nothing was linked</span>}
          {message}
        </p>
      )}
      <div className="mt-6 grid gap-6 md:grid-cols-[1.1fr_1fr]">
        <section className="rounded-2xl border border-blue-400/20 bg-[#101d2c] p-7" aria-labelledby="consent-title">
          <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">Step 1</p>
          <h2 id="consent-title" className="mt-1 text-lg font-semibold">Link Saker for {assistant.title}</h2>
          {!enabled ? (
            <p className="mt-4 text-sm leading-relaxed text-slate-300" role="status">
              Connect AI is being set up. Secure account linking is not
              available yet.
            </p>
          ) : signedOut ? (
            <>
              <p className="mt-4 text-sm text-slate-300">
                Sign in to your Saker account to authorize a connection.
              </p>
              <Link className={button + " mt-5"} href="/login?next=%2Fconnect-ai">
                Sign in to Saker
              </Link>
            </>
          ) : !target ? (
            <p className="mt-4 text-sm text-slate-300" role="status">
              {assistant.title} connections are not available yet.
            </p>
          ) : (
            <>
              {familyTargets.length > 1 && (
                <>
                  <label className="mt-5 block text-sm text-slate-300" htmlFor="assistant-client">
                    Connection method
                  </label>
                  <select
                    id="assistant-client"
                    value={target.id}
                    onChange={(e) => { setTargetId(e.target.value); setCopied(null); }}
                    className="mt-2 w-full rounded-lg border border-white/20 bg-[#080d14] p-3"
                  >
                    {familyTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.registered ? "Pre-registered client: " + t.name : "Paste the URL (recommended)"}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <fieldset className="mt-5 space-y-4" disabled={busy || loading || !!blocking || emailVerificationRequired}>
                <legend className="text-sm font-medium text-slate-200">What {assistant.title} may access</legend>
                <label className="flex items-start gap-3 text-sm text-slate-300">
                  <input type="checkbox" checked disabled className="mt-1" />
                  <span>
                    Training data (read)
                    <span className="mt-1 block text-xs text-slate-400">
                      Profile, workouts and routines, Builder plan and programs, nutrition, water, fasting, weight and recovery.
                    </span>
                  </span>
                </label>
                {OPTIONAL_PERMISSIONS.filter((p) => available.includes(p.scope)).map((p, index, list) => (
                  <div key={p.scope}>
                    {p.write && !list[index - 1]?.write && (
                      <p className="mb-3 border-t border-white/10 pt-4 text-xs leading-relaxed text-slate-400">
                        Changes are off unless you turn them on. Even then, every change is only a
                        proposal: nothing is written until you approve it on a Saker review page.
                      </p>
                    )}
                    <label className="flex items-start gap-3 text-sm text-slate-300">
                      <input
                        type="checkbox"
                        checked={permissions.includes(p.scope)}
                        onChange={(e) => setPermissions((chosen) => e.target.checked ? [...chosen, p.scope] : chosen.filter((x) => x !== p.scope))}
                        className="mt-1"
                      />
                      <span>
                        {p.write ? "Propose " + p.label.toLowerCase() : p.label}
                        <span className="mt-1 block text-xs text-slate-400">{p.detail}{p.write ? " Each one needs your approval in Saker." : ""}</span>
                      </span>
                    </label>
                  </div>
                ))}
              </fieldset>
              <p className="mt-6 text-xs leading-relaxed text-slate-400">
                Next, a secure sign-in page opens for your AI connection identity, then brings you back here. If you are
                already signed in there, it returns straight away and this page shows the result above.
              </p>
              <button
                className={button + " mt-3 w-full"}
                disabled={busy || loading || loadError || !!blocking || emailVerificationRequired}
                onClick={() => void connect(target.id, permissions)}
              >
                {busy
                  ? "Connecting…"
                  : blocking ? "Disconnect the existing link first"
                  : "Connect " + (target.registered ? target.name : assistant.title)}
                <ArrowUpRight size={16} />
              </button>
              {emailVerificationRequired && <p role="status" className="mt-4 text-sm text-amber-200">One-time email ownership verification is required for your current Saker address. <Link href="/auth/verify-email" className="underline">Verify your Saker email</Link>. Existing connections remain available to disconnect.</p>}
              {!target.registered && (
                <p className="mt-3 text-xs leading-relaxed text-slate-400">
                  After you link, Saker waits 30 minutes for {assistant.title} to
                  sign in. Only a client registered for {target.hosts.filter((h) => h !== "[::1]").join(" or ")} can
                  claim this link.
                </p>
              )}
              <p className="mt-3 text-xs leading-relaxed text-slate-400">
                Your Saker login and your AI connection login are separate.
                On the secure connection page, create or sign in to your email/password AI identity.
                Use that same identity in your assistant; no Google account is needed.
              </p>
              {blocking && <p role="status" className="mt-3 text-sm text-slate-300">Saker access is already linked. Finish setup in step 2. To change permissions or identity, disconnect the existing link before connecting again.</p>}
            </>
          )}
        </section>
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-7" aria-labelledby="add-title">
          <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">Step 2</p>
          <h2 id="add-title" className="mt-1 text-lg font-semibold">Add Saker in {assistant.title}</h2>
          {target?.registered ? (
            <>
              <Address />
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>Add an MCP server in {assistant.title} and paste the URL above. Use OAuth authentication.</li>
                <li>In the advanced OAuth settings, choose a user-defined client, paste the client ID below, leave the secret blank and set the token endpoint auth method to none.</li>
                <li>Create the connection and sign in with the same AI connection identity.</li>
              </ol>
              <div className="mt-5 rounded-xl bg-white/5 p-4">
                <p className="text-sm text-slate-300">OAuth client ID for {target.name}</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <code className="break-all text-sm text-blue-200">{target.id}</code>
                  <CopyButton value={target.id} id={"client-" + target.id} label="Copy client ID" />
                </div>
              </div>
            </>
          ) : family === "chatgpt" ? (
            <>
              <Address />
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>In ChatGPT, open Settings → Security and login and turn on Developer mode (shown on plans that allow custom connectors).</li>
                <li>Open Plugins (Apps or Connectors on some plans) and choose to add an MCP server.</li>
                <li>Name it Saker, paste the URL above and choose OAuth. Leave the client ID and secret empty; ChatGPT registers itself.</li>
                <li>Create it, sign in with your AI connection identity and allow access.</li>
                <li>In a new chat, turn on Saker from the tools menu.</li>
              </ol>
              <a href="https://developers.openai.com/plugins/deploy/connect-chatgpt" target="_blank" rel="noreferrer" className="mt-4 inline-flex text-sm text-blue-300">
                Current ChatGPT instructions ↗
              </a>
            </>
          ) : family === "claude" ? (
            <>
              <Address />
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>On claude.ai, open Settings → Connectors. On Team and Enterprise plans an owner adds it under Organization settings → Connectors.</li>
                <li>Choose Add custom connector, name it Saker and paste the URL above. Leave the advanced OAuth fields empty.</li>
                <li>Choose Add, then Connect. Sign in with your AI connection identity and allow access.</li>
                <li>Claude Desktop and the mobile apps use the same connector. In a chat, turn on Saker from the tools menu.</li>
              </ol>
            </>
          ) : (
            <>
              <Address />
              <p className="mt-5 text-sm text-slate-300">Claude Code:</p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <code className="break-all rounded-lg bg-white/5 px-4 py-3 text-sm text-blue-200">{claudeCode}</code>
                <CopyButton value={claudeCode} id="claude-code" label="Copy command" />
              </div>
              <p className="mt-2 text-sm text-slate-400">Then run /mcp, choose saker and Authenticate.</p>
              <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm text-slate-300">
                <li>Other clients: add a remote MCP server using Streamable HTTP and the URL above.</li>
                <li>Choose OAuth with automatic (dynamic) client registration. The client must receive the sign-in on localhost or 127.0.0.1.</li>
                <li>Sign in with your AI connection identity in the browser window that opens.</li>
              </ol>
            </>
          )}
          <p className="mt-5 text-xs leading-relaxed text-slate-400">
            Removed Saker from your assistant and added it again? Link again in step 1 first; each new setup needs its own link.
          </p>
        </section>
      </div>
      <section className="mt-6 rounded-2xl border border-white/10 p-7" aria-labelledby="test-title">
        <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">Step 3</p>
        <h2 id="test-title" className="mt-1 text-lg font-semibold">Run a test read</h2>
        <p className="mt-3 text-sm text-slate-300">Ask {assistant.title}: “Read my Saker profile and tell me which permissions I granted.” Then check the status here.</p>
        <button className="mt-3 inline-flex items-center gap-2 text-sm text-blue-300 disabled:opacity-50" disabled={loading || !enabled} onClick={() => void refresh()}>
          <RefreshCw size={14} /> Check connection status
        </button>
        <p className="mt-3 text-sm text-slate-400">The free Saker API may need about a minute to wake after being idle. Wait and retry if a request fails. If your assistant says authorization expired, sign in again there with the same AI identity; keep your existing Saker link.</p>
      </section>
      <section className="mt-10" aria-labelledby="connections-title">
        <h2 id="connections-title" className="text-lg font-semibold">
          Your connections
        </h2>
        {loading && !loaded ? (
          <p className="mt-3 text-sm text-slate-400">Loading connections…</p>
        ) : loadError ? (
          <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/5 p-5 text-sm text-slate-300">
            <p role="status">
              Saker is waking up. The service may be starting after being idle,
              so we could not check your connections yet. Wait a moment, then
              try again.
            </p>
            <button
              className="mt-3 rounded-lg border border-white/20 px-4 py-2 text-slate-200 hover:bg-white/5"
              disabled={loading}
              onClick={() => void refresh()}
            >
              {loading ? "Checking…" : "Retry connections"}
            </button>
          </div>
        ) : connections.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">
            No active AI connections.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {connections.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 p-5"
              >
                <div>
                  <p className="font-medium">
                    {c.name}
                    {c.host && <span className="ml-2 text-sm font-normal text-slate-400">{c.host}</span>}
                    <span className={"ml-2 text-xs " + (c.status === "repair_required" ? "text-amber-200" : "text-emerald-300")}>
                      {STATUS_LABELS[c.status ?? "linked"]}
                    </span>
                  </p>
                  {c.status === "repair_required" && <p className="mt-2 text-sm text-amber-200">The saved link cannot authorize your assistant. Repair removes it and links again with the same permissions.</p>}
                  {c.status === "waiting" && c.pending_until && <p className="mt-2 text-sm text-slate-300">Add Saker in your assistant before {new Date(c.pending_until).toLocaleTimeString()}. Unused links expire.</p>}
                  {c.verified_at && <p className="mt-2 text-xs text-slate-400">A read succeeded at {new Date(c.verified_at).toLocaleString()}. This is a recent check, not a guarantee of current availability.</p>}
                  <p className="mt-1 text-sm text-slate-400">
                    Granted: {c.permissions.map((p) => PERMISSION_LABELS[p] ?? p).join(", ")}
                  </p>
                </div>
                <div className="flex gap-2">
                  {c.status === "repair_required" && (
                    <button
                      disabled={busy || emailVerificationRequired}
                      onClick={() => void disconnect(c.id, c)}
                      className="rounded-lg bg-amber-300/90 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-amber-200 disabled:opacity-50"
                    >
                      Repair
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() => void disconnect(c.id)}
                    className="rounded-lg border border-white/20 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-50"
                  >
                    {c.status === "waiting" ? "Cancel" : "Disconnect"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <div className="mt-6 rounded-xl border border-white/10 p-5 text-sm leading-relaxed text-slate-400">
        <ShieldCheck className="mb-2 text-blue-300" size={22} />
        Read access is the default. An assistant can never post socially,
        change account settings or credentials, or delete your account. Every
        change it proposes opens a Saker review page, and nothing is written
        until you approve it there. Disconnect blocks future access. It cannot remove information already copied into your assistant. Review the <Link className="text-blue-300" href="/privacy-policy">privacy policy</Link> before sharing training data.
      </div>
      <p className="mt-7 text-sm text-slate-400">
        Try: “Analyze my last 12 weeks of training.” Or: “Review my Builder plan
        and propose changes for the next two weeks.”
      </p>
    </div>
  );
}
