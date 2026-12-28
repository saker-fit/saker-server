import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { createPowerliftingResultsHandler, type LinkOutcome } from './handler.ts';

const url = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
const service = createClient(url, key, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function failed(step: string, code: string | undefined): never {
  console.log(JSON.stringify({ event: 'powerlifting_results_db_failed', step, code }));
  throw new Error('database_unavailable');
}

Deno.serve(
  createPowerliftingResultsHandler({
    async authenticate(accessToken) {
      // Auth checks the signature, expiry and that the session still exists.
      const { data, error } = await service.auth.getUser(accessToken);
      if (!error) return data.user?.id ?? null;
      if (error.status === 401 || error.status === 403) return null;
      throw new Error('auth_unavailable');
    },
    async meet(raceId) {
      const { data, error } = await service.from('race_catalog')
        .select('source_race_id,date')
        .eq('id', raceId).eq('source', 'openpowerlifting').eq('is_published', true)
        .maybeSingle();
      if (error) failed('meet', error.code);
      return data && { path: data.source_race_id, date: data.date };
    },
    async birthYear(userId) {
      const { data, error } = await service.from('user_profiles')
        .select('date_of_birth').eq('id', userId).maybeSingle();
      if (error) failed('birth_year', error.code);
      const year = Number(String(data?.date_of_birth ?? '').slice(0, 4));
      return year > 1900 ? year : null;
    },
    async link(request) {
      const { data, error } = await service.rpc('link_official_result', {
        p_user_id: request.userId,
        p_participation_id: request.participationId,
        p_race_id: request.raceId,
        p_lifter_key: request.lifterKey,
        p_squat_kg: request.squatKg,
        p_bench_kg: request.benchKg,
        p_deadlift_kg: request.deadliftKg,
        p_total_kg: request.totalKg,
      });
      if (error) failed('link', error.code);
      return data as LinkOutcome;
    },
  }),
);
