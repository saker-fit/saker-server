const PUBLIC_SUPABASE_URL_ENV = "NEXT_PUBLIC_SUPABASE_URL";
const PUBLIC_SUPABASE_ANON_KEY_ENV = "NEXT_PUBLIC_SUPABASE_ANON_KEY";

const publicSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || null;
const publicSupabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || null;

function getOptionalEnv(name: string) {
  const value =
    name === PUBLIC_SUPABASE_URL_ENV
      ? publicSupabaseUrl
      : name === PUBLIC_SUPABASE_ANON_KEY_ENV
        ? publicSupabaseAnonKey
        : process.env[name]?.trim() || null;
  return value ? value : null;
}

function getRequiredEnv(name: string) {
  const value = getOptionalEnv(name);
  if (value) {
    return value;
  }

  throw new Error(`Missing ${name}`);
}

export function getSupabaseBrowserEnvError() {
  const missing: string[] = [];

  if (!getOptionalEnv(PUBLIC_SUPABASE_URL_ENV)) {
    missing.push(PUBLIC_SUPABASE_URL_ENV);
  }

  if (!getOptionalEnv(PUBLIC_SUPABASE_ANON_KEY_ENV)) {
    missing.push(PUBLIC_SUPABASE_ANON_KEY_ENV);
  }

  if (missing.length === 0) {
    return null;
  }

  return `Missing ${missing.join(" and ")}. Add them in Vercel Project Settings -> Environment Variables so Next.js can expose them to the browser.`;
}

export function hasSupabaseBrowserEnv() {
  return getSupabaseBrowserEnvError() == null;
}

export function getSupabaseUrl() {
  const value = getOptionalEnv(PUBLIC_SUPABASE_URL_ENV);
  if (value) {
    return value;
  }

  throw new Error(getSupabaseBrowserEnvError() ?? `Missing ${PUBLIC_SUPABASE_URL_ENV}`);
}

export function getSupabaseAnonKey() {
  const value = getOptionalEnv(PUBLIC_SUPABASE_ANON_KEY_ENV);
  if (value) {
    return value;
  }

  throw new Error(getSupabaseBrowserEnvError() ?? `Missing ${PUBLIC_SUPABASE_ANON_KEY_ENV}`);
}

export function getSupabaseServiceRoleKey() {
  return getRequiredEnv("SUPABASE_SERVICE_ROLE_KEY");
}
