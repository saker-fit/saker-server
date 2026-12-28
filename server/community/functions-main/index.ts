// Dispatcher for the Saker edge functions a self-hosted server runs. Only the
// functions named here are reachable. Each one checks the caller's sign-in itself.
const functions: Record<string, string[]> = {
  'delete-account': ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
  'off-text-search': [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'OFF_USER_AGENT',
  ],
  // Woken by this server's database with a Vault secret it checks itself
  // (community.sql sets the secret up). Phones on this server get pushes
  // through the Saker push gateway (content-free).
  'push-sender': [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'PUSH_GATEWAY_URL',
    'PUSH_GATEWAY_API_KEY',
    'PUSH_SERVER_ORIGIN',
  ],
};

Deno.serve(async (request: Request) => {
  const slug = new URL(request.url).pathname.split('/')[1] ?? '';
  const keys = functions[slug];
  if (keys === undefined) return new Response('', { status: 404 });
  try {
    // A function receives only the settings it needs, never the whole environment.
    const envVars = keys
      .map((key) => [key, Deno.env.get(key)])
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '');
    // deno-lint-ignore no-explicit-any
    const worker = await (globalThis as any).EdgeRuntime.userWorkers.create({
      servicePath: `/home/deno/functions/${slug}`,
      memoryLimitMb: 150,
      workerTimeoutMs: 60000,
      noModuleCache: false,
      envVars,
    });
    return await worker.fetch(request);
  } catch {
    return Response.json({ error: 'function_dependency_unavailable' }, { status: 503 });
  }
});
