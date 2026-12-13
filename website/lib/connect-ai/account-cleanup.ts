import "server-only";
import { z } from "zod";
import { getRuntime } from "./runtime.ts";

const manifestSchema = z.strictObject({
  deletionRequestId: z.uuid(), owner: z.uuid(),
  connections: z.array(z.strictObject({ id: z.uuid(), previewIds: z.array(z.uuid()).max(1000) })).max(100),
});

/** No endpoint accepts this input. The existing password/DELETE-confirmed durable workflow
 * must first obtain canProceed and an exact owner/request-bound backend manifest.
 * No production cleanup is performed by creating this helper. Failures leave that workflow
 * incomplete for an identical-request retry; it must not claim successful deletion.
 */
/** True when the connection store the cleanup writes to is configured. */
export function connectAiCleanupAvailable(): boolean {
  return getRuntime() !== null;
}

export async function cleanupConnectAiAccount(input: z.input<typeof manifestSchema>) {
  const manifest = manifestSchema.parse(input);
  const runtime = getRuntime();
  if (!runtime) {
    if (manifest.connections.length) throw new Error("AI cleanup unavailable");
    return;
  }
  for (const connection of manifest.connections) await runtime.store.retireForDeletedAccount(manifest.owner, manifest.deletionRequestId, connection.id, connection.previewIds);
}
