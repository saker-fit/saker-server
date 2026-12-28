import {
  checkRecentSignIn,
  decodeJwtClaims,
  deletionFailureBody,
  publicStage,
  REAUTH_MAX_AGE_SECONDS,
} from './policy.ts';
import { assert, assertEquals, fakeJwt } from './test_support.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = 1_800_000_000;

function token(amr: unknown, extra: Record<string, unknown> = {}) {
  return fakeJwt({ sub: USER, iat: NOW, exp: NOW + 3600, amr, ...extra });
}

Deno.test('a password sign-in one minute ago is fresh', () => {
  const decision = checkRecentSignIn(
    token([{ method: 'password', timestamp: NOW - 60 }]),
    USER,
    NOW,
  );
  assertEquals(decision, { ok: true, authenticatedAt: NOW - 60 });
});

Deno.test('a 30-minute-old sign-in is refused even with a brand-new iat', () => {
  const decision = checkRecentSignIn(
    token([{ method: 'password', timestamp: NOW - 30 * 60 }]),
    USER,
    NOW,
  );
  assertEquals(decision, { ok: false, code: 'reauth_required' });
});

Deno.test('exactly the limit is accepted, one second past is refused', () => {
  const at = NOW - REAUTH_MAX_AGE_SECONDS;
  assert(checkRecentSignIn(token([{ method: 'password', timestamp: at }]), USER, NOW).ok);
  assert(!checkRecentSignIn(token([{ method: 'password', timestamp: at - 1 }]), USER, NOW).ok);
});

Deno.test('a token refresh does not count as a sign-in', () => {
  const decision = checkRecentSignIn(
    token([
      { method: 'token_refresh', timestamp: NOW - 5 },
      { method: 'password', timestamp: NOW - 2 * 3600 },
    ]),
    USER,
    NOW,
  );
  assertEquals(decision, { ok: false, code: 'reauth_required' });
});

Deno.test('a fresh TOTP on an old password session is refused', () => {
  // A stolen session can enroll and verify its own TOTP factor.
  const decision = checkRecentSignIn(
    token([
      { method: 'totp', timestamp: NOW - 30 },
      { method: 'password', timestamp: NOW - 3600 },
    ]),
    USER,
    NOW,
  );
  assertEquals(decision, { ok: false, code: 'reauth_required' });
});

Deno.test('every method other than password is refused, however fresh', () => {
  for (const method of [
    'otp',
    'recovery',
    'magiclink',
    'oauth',
    'totp',
    'mfa/phone',
    'mfa/webauthn',
    'sso/saml',
    'web3',
    'phone',
    'invite',
    'email/signup',
    'email_change',
    'anonymous',
    'token_refresh',
  ]) {
    assertEquals(
      checkRecentSignIn(token([{ method, timestamp: NOW - 5 }]), USER, NOW),
      { ok: false, code: 'reauth_required' },
      method,
    );
  }
});

Deno.test('a fresh Apple sign-in counts only for an account linked to Apple', () => {
  const amr = [{ method: 'oauth', timestamp: NOW - 5 }];
  const linked = { app_metadata: { providers: ['email', 'apple'] } };
  assertEquals(checkRecentSignIn(token(amr, linked), USER, NOW), {
    ok: true,
    authenticatedAt: NOW - 5,
  });
  const old = [{ method: 'oauth', timestamp: NOW - 3600 }];
  assert(!checkRecentSignIn(token(old, linked), USER, NOW).ok);
  for (const extra of [
    { app_metadata: { providers: ['email', 'google'] } },
    { app_metadata: { providers: 'apple' } },
    // Owner-editable metadata never counts.
    { user_metadata: { providers: ['apple'] } },
  ]) {
    assert(!checkRecentSignIn(token(amr, extra), USER, NOW).ok);
  }
  const otp = [{ method: 'otp', timestamp: NOW - 5 }];
  assert(!checkRecentSignIn(token(otp, linked), USER, NOW).ok);
});

Deno.test('the latest password timestamp is used, not other methods', () => {
  const decision = checkRecentSignIn(
    token([
      { method: 'otp', timestamp: NOW - 1 },
      { method: 'password', timestamp: NOW - 120 },
      { method: 'password', timestamp: NOW - 7200 },
      { method: 'mfa/webauthn', timestamp: NOW - 2 },
    ]),
    USER,
    NOW,
  );
  assertEquals(decision, { ok: true, authenticatedAt: NOW - 120 });
});

Deno.test('missing, empty or malformed amr is refused', () => {
  for (const amr of [undefined, [], 'password', [{ method: 'password' }], [null]]) {
    assertEquals(
      checkRecentSignIn(token(amr), USER, NOW),
      { ok: false, code: 'reauth_required' },
      `amr=${JSON.stringify(amr)}`,
    );
  }
});

Deno.test('another user\'s token or an anonymous token is refused', () => {
  const fresh = [{ method: 'password', timestamp: NOW - 5 }];
  assert(!checkRecentSignIn(token(fresh), '22222222-2222-4222-8222-222222222222', NOW).ok);
  assert(!checkRecentSignIn(token(fresh, { is_anonymous: true }), USER, NOW).ok);
});

Deno.test('a sign-in time far in the future is refused', () => {
  assert(!checkRecentSignIn(token([{ method: 'password', timestamp: NOW + 600 }]), USER, NOW).ok);
  assert(checkRecentSignIn(token([{ method: 'password', timestamp: NOW + 30 }]), USER, NOW).ok);
});

Deno.test('a token that is not a JWT is refused', () => {
  assertEquals(decodeJwtClaims('not-a-token'), null);
  assertEquals(decodeJwtClaims('a.%%%.c'), null);
  assert(!checkRecentSignIn('not-a-token', USER, NOW).ok);
});

Deno.test('failure bodies carry stage codes only', () => {
  assertEquals(publicStage('delete_database'), 'delete_database');
  assertEquals(publicStage('delete_account_owned_data: permission denied'), 'account_deletion_failed');
  assertEquals(publicStage('mark_failed'), 'account_deletion_failed');
  assertEquals(publicStage(undefined), 'account_deletion_failed');
  const body = deletionFailureBody('delete_storage', 'req-1', ['apple_health']);
  assertEquals(body, {
    error: 'account_deletion_failed',
    stage: 'delete_storage',
    request_id: 'req-1',
    external_systems_untouched: ['apple_health'],
  });
  assert(!('message' in body));
});
