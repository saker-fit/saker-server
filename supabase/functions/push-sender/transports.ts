// Builds the push-sender's transports from its settings. A transport whose
// settings are missing is null, and its rows are reported
// skipped_unconfigured.
import { ApnsSender, apnsConfigFrom } from '../_shared/push/apns.ts';
import { FcmSender, fcmServiceAccountFrom } from '../_shared/push/fcm.ts';
import { GatewayClient, serverOrigin } from '../_shared/push/gateway_protocol.ts';
import type { FetchLike } from '../_shared/push/types.ts';
import type { Transports } from './handler.ts';

export function createTransports(read: (name: string) => string, fetchImpl: FetchLike, now: () => Date): Transports {
  const apns = apnsConfigFrom(read);
  const fcm = fcmServiceAccountFrom(read('FCM_SERVICE_ACCOUNT_JSON'));
  const gatewayUrl = read('PUSH_GATEWAY_URL');
  const origin = serverOrigin(read('PUSH_SERVER_ORIGIN'));
  return {
    apns: apns ? new ApnsSender(apns, fetchImpl, now) : null,
    fcm: fcm ? new FcmSender(fcm, fetchImpl, now) : null,
    gateway: gatewayUrl.startsWith('https://') && origin
      ? new GatewayClient(gatewayUrl, origin, read('PUSH_GATEWAY_API_KEY'), fetchImpl, now)
      : null,
  };
}
