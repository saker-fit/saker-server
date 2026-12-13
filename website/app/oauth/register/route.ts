import { OPTIONS, registerRoute } from "@/lib/connect-ai/oauth-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = registerRoute;
export { OPTIONS };
