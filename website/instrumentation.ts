import type { Instrumentation } from "next";

import { logErrorEvent, routePattern, safeDigest, safeErrorName } from "@/lib/security/error-report";

/** One structured line per server error, next to the stack Next already logs. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const value = error as { name?: unknown; digest?: unknown } | null;
  logErrorEvent({
    source: "server",
    name: safeErrorName(value?.name),
    digest: safeDigest(value?.digest),
    route: routePattern(context.routePath),
    kind: context.routeType,
    method: typeof request.method === "string" ? request.method.slice(0, 10) : undefined,
  });
};
