import type { PreparedFederationTransport } from './federation-delivery-worker.js';
import type { FederationPublicDeliveryFetch } from './federation-public-fetch.js';

/** Delivery through the safe fetch layer. Every send resolves and checks the target
 * again, so a peer whose name now points somewhere private cannot be reached, and
 * no redirect is followed. Each prepared attempt sends once and joins its own I/O. */
export function createFederationPublicTransport(
  fetcher: FederationPublicDeliveryFetch,
): (
  target: string,
  signal: AbortSignal,
) => Promise<PreparedFederationTransport> {
  return (target, signal) => {
    signal.throwIfAborted();
    const controller = new AbortController();
    let active: Promise<unknown> = Promise.resolve();
    let used = false;
    return Promise.resolve(
      Object.freeze({
        reattest: (external: AbortSignal) => {
          external.throwIfAborted();
          return Promise.resolve();
        },
        send(request, external) {
          if (used || request.target !== target)
            return Promise.reject(new Error('federation_transport_rejected'));
          used = true;
          const sending = fetcher.post(
            target,
            request.headers,
            request.body,
            AbortSignal.any([signal, external, controller.signal]),
          );
          active = sending.catch(() => undefined);
          return sending;
        },
        async close() {
          controller.abort();
          await active;
        },
      } satisfies PreparedFederationTransport),
    );
  };
}
