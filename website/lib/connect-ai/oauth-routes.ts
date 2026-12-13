import { getRuntime } from "./runtime.ts";
import { trustedIngressKey } from "./ingress.ts";
import { authorize, errorPage, oauthError, preflight, register, revoke, token } from "./oauth-server.ts";

/** The /oauth endpoints exist only while saker.fit is the advertised authorization server. */
function sakerRuntime(request: Request) {
  const r = getRuntime();
  if (!r || r.config.authorizationServer !== "saker") return null;
  // Issuer endpoints live on the canonical origin, never the app-host cookie origin.
  return new URL(request.url).origin === r.config.origin ? r : null;
}
const notFound = () => oauthError(404, "not_found");
export const OPTIONS = () => preflight();
export async function registerRoute(request: Request) {
  const r = sakerRuntime(request);
  if (!r) return notFound();
  let ingress: string | null;
  try { ingress = trustedIngressKey(request); } catch { return oauthError(503, "temporarily_unavailable"); }
  return register(r.config, r.store, request, ingress);
}
export async function authorizeRoute(request: Request) {
  const r = sakerRuntime(request);
  if (!r) return errorPage(404, "Saker sign-in for assistants is not available here.");
  let ingress: string | null;
  try { ingress = trustedIngressKey(request); }
  catch { return errorPage(503, "Saker is temporarily unavailable. Wait a minute, then connect again from your assistant."); }
  return authorize(r.config, r.store, new URL(request.url), ingress);
}
export async function tokenRoute(request: Request) {
  const r = sakerRuntime(request);
  if (!r) return notFound();
  let ingress: string | null;
  try { ingress = trustedIngressKey(request); } catch { return oauthError(503, "temporarily_unavailable"); }
  return token(r.config, r.store, request, ingress);
}
export async function revokeRoute(request: Request) {
  const r = sakerRuntime(request);
  if (!r) return notFound();
  let ingress: string | null;
  try { ingress = trustedIngressKey(request); } catch { return oauthError(503, "temporarily_unavailable"); }
  return revoke(r.store, request, ingress);
}
