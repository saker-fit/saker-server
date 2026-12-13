import test from "node:test";
import assert from "node:assert/strict";
import { redirectDisplay, redirectTrust } from "../../lib/connect-ai/redirect-trust.ts";

test("only each assistant's own connector callback counts as standard", () => {
  assert.equal(redirectTrust("chatgpt", "https://chatgpt.com/connector_platform_oauth_redirect"), "standard");
  assert.equal(redirectTrust("claude", "https://claude.ai/api/mcp/auth_callback"), "standard");
  assert.equal(redirectTrust("claude", "https://claude.com/api/mcp/auth_callback"), "standard");
  // A custom GPT's action callback lives on the same host.
  assert.equal(redirectTrust("chatgpt", "https://chatgpt.com/aip/g-abc123/oauth/callback"), "nonstandard");
  assert.equal(redirectTrust("chatgpt", "https://chat.openai.com/aip/g-abc123/oauth/callback"), "nonstandard");
  // Close is not equal: a query string, a trailing slash or the other family's path.
  assert.equal(redirectTrust("chatgpt", "https://chatgpt.com/connector_platform_oauth_redirect?x=1"), "nonstandard");
  assert.equal(redirectTrust("chatgpt", "https://chatgpt.com/connector_platform_oauth_redirect/"), "nonstandard");
  assert.equal(redirectTrust("claude", "https://chatgpt.com/connector_platform_oauth_redirect"), "nonstandard");
  assert.equal(redirectTrust("local", "http://localhost:33418/callback"), "local");
});

test("the displayed address has host and path but never the query", () => {
  assert.equal(redirectDisplay("https://chatgpt.com/aip/g-abc/oauth/callback?state=secret"), "chatgpt.com/aip/g-abc/oauth/callback");
  assert.equal(redirectDisplay("https://claude.ai/"), "claude.ai");
  assert.equal(redirectDisplay("not a url"), "an unknown address");
  assert.ok(redirectDisplay("https://chatgpt.com/" + "a".repeat(500)).length <= 120);
});
