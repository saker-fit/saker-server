// Deploy to the dedicated tenant's post-login flow before enabling the website gate.
// Required Action settings: LINK_CLIENT_ID and MCP_RESOURCE (https://saker.fit/mcp).
// No Management API credential, email address claim or identity reassignment.
exports.onExecutePostLogin = async (event, api) => {
  const linkingClient = event.secrets?.LINK_CLIENT_ID;
  const resource = event.secrets?.MCP_RESOURCE;
  let origin;
  try {
    const url = new URL(resource);
    if (!linkingClient || url.protocol !== "https:" || url.pathname !== "/mcp" || url.username || url.password || url.search || url.hash) throw new Error("Invalid configuration");
    origin = url.origin;
  } catch { api.access.deny("Saker connection settings are temporarily unavailable."); return; }
  if (event.client?.client_id !== linkingClient && event.resource_server?.identifier !== resource) return;
  if (event.user?.email_verified !== true) {
    api.access.deny("saker_email_verification_required");
    return;
  }
  const claim = `${origin}/email_verified`;
  api.idToken.setCustomClaim(claim, true);
  api.accessToken.setCustomClaim(claim, true);
};
