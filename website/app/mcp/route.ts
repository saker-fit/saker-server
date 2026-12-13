import { createEndpoint } from "@/lib/mcp/endpoint";
import { mcpDeployment } from "@/lib/mcp/deployment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;
const handle = createEndpoint(mcpDeployment);
export const POST = handle;
export const GET = handle;
export const DELETE = handle;
