import { protectedResourceMetadata } from "@/lib/mcp/endpoint";
import { mcpDeployment } from "@/lib/mcp/deployment";

// Some MCP clients probe the origin-level path before the /mcp-suffixed one.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET() {
  return protectedResourceMetadata(mcpDeployment);
}
