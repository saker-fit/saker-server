import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { ASSISTANT_FAMILIES, connectionOrigin } from "@/lib/connect-ai/config";
import { firstParty, firstPartyEmailOwnership } from "@/lib/connect-ai/first-party";
import { availablePermissions } from "@/lib/connect-ai/available";
import { loadRequest, requestBindingCookie, RequestNotBound } from "@/lib/connect-ai/oauth-server";
import { OPTIONAL_PERMISSIONS, TRAINING_READ_DETAIL, consentPreset } from "@/lib/connect-ai/permission-labels";
import { redirectDisplay, redirectTrust } from "@/lib/connect-ai/redirect-trust";
import { AccessDenied } from "@/lib/mcp/access";
import ConsentForm from "./consent-form";
import ConsentOrigin from "./consent-origin";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Connect an assistant",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-[#080d14] text-slate-100">
      <div className="mx-auto max-w-xl px-6 py-12 md:py-20">
        <Link href="/" className="font-bold tracking-[0.22em]">SAKER</Link>
        <div className="mt-10">{children}</div>
      </div>
    </main>
  );
}
function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Shell>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <div className="mt-4 text-slate-300">{children}</div>
    </Shell>
  );
}
const unavailable = (
  <Notice title="Saker is waking up">
    The service may be starting after being idle. Wait a minute, then reload this page.
  </Notice>
);
const notBound = (
  <Notice title="Open this from your assistant">
    This sign-in request was started in a different browser. For your safety it only works in the browser
    where you began connecting. Go back to your assistant and connect Saker again from this browser. If you
    did not start connecting an assistant, close this page.
  </Notice>
);
/**
 * OAuth consent for an assistant that registered itself at /oauth/register.
 * The athlete's normal Saker session is the sign-in; the decision goes to
 * /oauth/decision on this same origin.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ request?: string; error?: string }>;
}) {
  const { request: id = "", error } = await searchParams;
  const r = getRuntime();
  if (!r || r.config.authorizationServer !== "saker")
    return <Notice title="Connect AI is unavailable">Assistant sign-in is not available yet.</Notice>;
  const next = "/oauth/consent?request=" + encodeURIComponent(id);
  if ((await headers()).get("host") !== new URL(connectionOrigin(r.config)).host)
    redirect(connectionOrigin(r.config) + next);
  let loaded: Awaited<ReturnType<typeof loadRequest>>;
  try {
    const cookie = /^[A-Za-z0-9_-]{43}$/.test(id) ? requestBindingCookie(r.config, id) : null;
    loaded = await loadRequest(r.store, id, cookie ? (await cookies()).get(cookie.name)?.value ?? null : null);
  } catch (failure) {
    if (failure instanceof RequestNotBound) return notBound;
    return unavailable;
  }
  if (!loaded)
    return (
      <Notice title="This sign-in request expired">
        Requests last 10 minutes. Go back to your assistant and connect Saker again.
      </Notice>
    );
  try {
    await firstParty();
  } catch (failure) {
    if (failure instanceof AccessDenied) redirect("/login?next=" + encodeURIComponent(next));
    return unavailable;
  }
  let available: string[];
  let emailBlocked: boolean;
  try {
    const [offered, email] = await Promise.all([availablePermissions(r.config), firstPartyEmailOwnership()]);
    available = offered;
    emailBlocked = email.enforcement_required && !email.verified;
  } catch {
    return unavailable;
  }
  if (emailBlocked)
    return (
      <Notice title="Verify your Saker email first">
        One-time email ownership verification is required before connecting an assistant.{" "}
        <Link href="/auth/verify-email" className="text-blue-300 underline">Verify your Saker email</Link>, then
        reload this page.
      </Notice>
    );
  const { request, client } = loaded;
  const family = ASSISTANT_FAMILIES[client.family].name;
  const preset = (scope: string) => consentPreset(scope, request.scopes);
  const options = OPTIONAL_PERMISSIONS.filter((p) => available.includes(p.scope));
  return (
    <Shell>
      <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">Connect an assistant</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">Allow {family} to use your Saker data?</h1>
      <ConsentOrigin
        family={family}
        clientName={client.client_name}
        host={client.host}
        returnsTo={redirectDisplay(request.redirect_uri)}
        trust={redirectTrust(client.family, request.redirect_uri)}
      />
      {error === "unavailable" && (
        <p role="alert" className="mt-6 rounded-xl border border-amber-400/40 bg-amber-400/10 p-4 text-sm text-amber-100">
          Saker was temporarily unavailable, so nothing was connected. Wait a minute, then choose again.
        </p>
      )}
      <ConsentForm
        requestId={id}
        family={family}
        readDetail={TRAINING_READ_DETAIL}
        options={options.map((p) => ({ ...p, checked: preset(p.scope) }))}
      />
      <div className="mt-6 rounded-xl border border-white/10 p-5 text-sm leading-relaxed text-slate-400">
        <ShieldCheck className="mb-2 text-blue-300" size={22} />
        {family} gets access to Saker only, never your Saker password or account settings. It cannot post
        socially, change credentials or delete your account. Disconnect any time on{" "}
        <Link className="text-blue-300" href="/connect-ai">Connect AI</Link>; that blocks further access but
        cannot remove information already copied into the assistant.
      </div>
    </Shell>
  );
}
