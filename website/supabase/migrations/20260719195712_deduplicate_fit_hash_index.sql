-- Some hosted environments already received the FIT idempotency index through
-- an earlier remote-only repair. Keep exactly one equivalent unique index.

do $cleanup$
begin
  if to_regclass('public.idx_health_activities_fit_hash') is not null
     and to_regclass('public.health_activities_user_fit_file_hash_uniq') is not null then
    drop index public.health_activities_user_fit_file_hash_uniq;
  end if;
end;
$cleanup$;
