// Sealed device handles for the Saker push gateway.
//
// handle = "v1." + base64url(iv[12] || AES-256-GCM(json, aad))
// json   = {"p": provider, "t": token, "e": environment, "s": server origin}
// iv     = HMAC-SHA256(iv key, json)[0..12], the iv key derived from the
//          sealing key. So the same phone token for the same server always
//          seals to the same handle, and a server can tell that a phone moved
//          to another account (it deletes the old account's row, as Saker
//          Cloud does with raw tokens). Equal handles only reveal equal
//          inputs; different inputs never share an iv.
//
// Only the gateway holds the key (PUSH_GATEWAY_SEALING_KEY, 32 random bytes,
// base64 or base64url). A self-hosted server stores the handle and never sees
// the phone's APNs or FCM token. PUSH_GATEWAY_SEALING_KEY_PREVIOUS keeps old
// handles working during a key rotation.
import { base64UrlDecode, base64UrlEncode, buf, concatBytes, fromUtf8, utf8 } from '../_shared/push/encoding.ts';

const AAD = utf8('saker-push-gateway/v1');
export const HANDLE_PREFIX = 'v1.';

export interface SealedDevice {
  provider: 'apns' | 'fcm';
  token: string;
  environment: 'production' | 'sandbox';
  server: string;
}

export interface SealingKey {
  aes: CryptoKey;
  iv: CryptoKey;
}

/** Imports a 32-byte key from base64 / base64url; null when missing or malformed. */
export async function importSealingKey(raw: string): Promise<SealingKey | null> {
  const text = raw.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (!text) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(text);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  const aes = await crypto.subtle.importKey('raw', buf(bytes), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const ivKeyBytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', buf(concatBytes(utf8('saker-push-gateway/v1/iv-key'), bytes))),
  );
  const iv = await crypto.subtle.importKey('raw', buf(ivKeyBytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return { aes, iv };
}

export async function seal(key: SealingKey, device: SealedDevice): Promise<string> {
  const plaintext = utf8(JSON.stringify({
    p: device.provider,
    t: device.token,
    e: device.environment,
    s: device.server,
  }));
  const iv = new Uint8Array(await crypto.subtle.sign('HMAC', key.iv, buf(plaintext))).slice(0, 12);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(AAD) }, key.aes, buf(plaintext)),
  );
  return HANDLE_PREFIX + base64UrlEncode(concatBytes(iv, ciphertext));
}

/** Opens a handle with the first key that fits; null when none does. */
export async function open(keys: SealingKey[], handle: string): Promise<SealedDevice | null> {
  if (!handle.startsWith(HANDLE_PREFIX) || handle.length > 4096) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(handle.slice(HANDLE_PREFIX.length));
  } catch {
    return null;
  }
  if (bytes.length < 12 + 16 + 2) return null;
  const iv = bytes.slice(0, 12);
  const ciphertext = bytes.slice(12);
  for (const key of keys) {
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: buf(iv), additionalData: buf(AAD) },
        key.aes,
        buf(ciphertext),
      );
      const json = JSON.parse(fromUtf8(new Uint8Array(plaintext)));
      if (
        (json.p !== 'apns' && json.p !== 'fcm') || typeof json.t !== 'string' ||
        (json.e !== 'production' && json.e !== 'sandbox') || typeof json.s !== 'string'
      ) {
        return null;
      }
      return { provider: json.p, token: json.t, environment: json.e, server: json.s };
    } catch {
      // Try the next key.
    }
  }
  return null;
}
