import { authorizeRoute } from "@/lib/connect-ai/oauth-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = authorizeRoute;
