import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { ApnsSender, apnsConfigFrom } from '../_shared/push/apns.ts';
import { FcmSender, fcmServiceAccountFrom } from '../_shared/push/fcm.ts';
import { DEFAULT_LIMITS, handleRequest, RateLimiter } from './handler.ts';
import { importSealingKey } from './seal.ts';

// Runs on Saker Cloud only. Function secrets (never in the repo; see
// docs/release/PUSH_NOTIFICATION_KEYS.md):
//   PUSH_GATEWAY_SEALING_KEY            32 random bytes, base64 (required)
//   PUSH_GATEWAY_SEALING_KEY_PREVIOUS   optional, during a key rotation
//   APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID
//   FCM_SERVICE_ACCOUNT_JSON
// The same APNs and FCM secrets as push-sender.
function env(name: string): string {
  return Deno.env.get(name)?.trim() ?? '';
}

const now = () => new Date();
const apns = apnsConfigFrom(env);
const fcm = fcmServiceAccountFrom(env('FCM_SERVICE_ACCOUNT_JSON'));
const transports = {
  apns: apns ? new ApnsSender(apns, fetch, now) : null,
  fcm: fcm ? new FcmSender(fcm, fetch, now) : null,
};
const sealingKeys = Promise.all([
  importSealingKey(env('PUSH_GATEWAY_SEALING_KEY')),
  importSealingKey(env('PUSH_GATEWAY_SEALING_KEY_PREVIOUS')),
]).then(([current, previous]) =>
  // Without a current key nothing is sealed or opened.
  current ? [current, ...(previous ? [previous] : [])] : []
);
const limiter = new RateLimiter();

Deno.serve(async (req: Request) =>
  handleRequest(req, {
    sealingKeys: await sealingKeys,
    transports,
    limits: DEFAULT_LIMITS,
    limiter,
    now,
  })
);
