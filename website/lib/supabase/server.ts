import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { cookies, headers } from "next/headers";

import type { Database } from "./database.types.ts";
import { createAuthFetch } from "./auth-fetch.ts";
import { supabaseCookieOptions } from "./cookie-options.ts";
import { getSupabaseAnonKey, getSupabaseUrl } from "./env.ts";

/** `signingOut`: the session's cookies go away whatever the sign-in service answers. */
export async function createSupabaseServerClient({ signingOut = false }: { signingOut?: boolean } = {}) {
  const cookieStore = await cookies();
  const authFetch = createAuthFetch(headers);

  return createServerClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookieOptions: supabaseCookieOptions(),
    global: { fetch: authFetch.fetch },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        if (!signingOut && authFetch.dropsLimitedSession(cookiesToSet)) return;
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Components can read cookies but not always write them.
        }
      },
    },
  });
}

/** Drops this browser's session cookies without asking the sign-in service. Server Functions and Route Handlers only. */
export async function forgetSessionCookies(): Promise<void> {
  const cookieStore = await cookies();
  for (const { name } of cookieStore.getAll()) {
    if (/^sb-.+-auth-token(\.\d+)?$/.test(name)) cookieStore.delete(name);
  }
}

type SessionResponseFactory = (requestHeaders: Headers) => NextResponse;

export async function updateSession(
  request: NextRequest,
  requestHeaders?: Headers,
  responseFactory?: SessionResponseFactory,
) {
  const forwardedHeaders = new Headers(requestHeaders ?? request.headers);
  const pendingCookies = new Map<string, { name: string; value: string; options: CookieOptions }>();
  const createResponse = () =>
    responseFactory
      ? responseFactory(forwardedHeaders)
      : NextResponse.next({
          request: {
            headers: forwardedHeaders,
          },
        });

  let response = createResponse();

  const authFetch = createAuthFetch(() => request.headers);
  const supabase = createServerClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookieOptions: supabaseCookieOptions(),
    global: { fetch: authFetch.fetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        if (authFetch.dropsLimitedSession(cookiesToSet)) return;
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        // The proxy may have cloned headers before refresh. Forward the updated
        // session in this same request, retaining its nonce and route headers.
        forwardedHeaders.set("cookie", request.headers.get("cookie") ?? "");
        cookiesToSet.forEach((cookie) => pendingCookies.set(cookie.name, cookie));
        response = createResponse();
        pendingCookies.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options);
        });
        response.headers.set("Cache-Control", "private, no-store, max-age=0");
        response.headers.set("Pragma", "no-cache");
        response.headers.set("Expires", "0");
      },
    },
  });

  await supabase.auth.getUser();

  return response;
}
