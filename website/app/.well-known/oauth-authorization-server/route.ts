import { authorizationServerMetadata } from "@/lib/mcp/endpoint";
import { mcpDeployment } from "@/lib/mcp/deployment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET() {
  return authorizationServerMetadata(mcpDeployment);
}
