-- Forward only: a plan suggestion can be sent.
--
-- Review of build 142: every call of send_plan_suggestion answered "Check the suggestion". The
-- suggestion is tried out as the plan's owner, and since security round 1 every write of a signed-in
-- request needs a live session of the account it is for. The owner has none in the helper's request.
-- The release test ran as the database admin, which that check leaves alone, so it passed.
--
-- The try-out now checks the helper's own session first and then marks this transaction and this
-- owner; the write barrier accepts only that mark, and never for an account that is being deleted.
-- Clients cannot set it: PostgREST has no way to set a database setting. The try-out always rolls
-- its changes back, as before. Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.saker_authenticated_write_barrier()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- Effective SQL privileges can be definer-owned; the authenticated request
  -- identity is still the issuer-controlled JWT. Trusted service cleanup bypasses.
  IF current_setting('role',true)='authenticated'
    AND NOT public.saker_account_access_allowed()
    -- Trying a plan suggestion (private.plan_suggestion_try): the helper's own session was
    -- checked there, every write is rolled back, and it only counts for this owner here and now.
    AND NOT coalesce(current_setting('app.plan_suggestion_owner',true)
        =pg_current_xact_id()::text||':'||auth.uid()::text
      AND NOT private.saker_account_deletion_blocks_access(auth.uid()),false) THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END; $function$;

CREATE OR REPLACE FUNCTION private.plan_suggestion_try(p_owner uuid, p_actions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_result jsonb;
BEGIN
  -- The person sending it needs a live session of their own.
  IF NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE = '42501';
  END IF;
  -- As trg_comment_notify asks for someone else (private.can_view_post_as): an error undoes the
  -- change of caller together with everything else in the block.
  BEGIN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_owner)::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_owner::text, true);
    -- The owner has no session in this request; private.saker_authenticated_write_barrier
    -- would refuse the changes that are tried here.
    PERFORM set_config('app.plan_suggestion_owner', pg_catalog.pg_current_xact_id()::text || ':' || p_owner::text, true);
    v_result := private.saker_change_plan(p_owner, NULL, 'change_preview', private.plan_suggestion_change(p_actions));
    DELETE FROM private.ai_plan_previews AS p WHERE p.id = (v_result ->> 'preview_id')::uuid AND p.user_id = p_owner;
    PERFORM set_config('app.plan_suggestion_owner', '', true);
    PERFORM set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    PERFORM set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  EXCEPTION
    WHEN SQLSTATE 'PA429' THEN
      RAISE EXCEPTION 'Try again later.' USING ERRCODE = '54000', HINT = 'plan_suggestion_busy';
    WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '42501' OR SQLSTATE 'P9B01' OR SQLSTATE '22003' THEN
      RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
  END;
  IF v_result ->> 'status' = 'conflict' THEN
    RAISE EXCEPTION 'The plan changed.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_changed';
  ELSIF v_result ->> 'status' IS DISTINCT FROM 'preview' THEN
    RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_authenticated_write_barrier(), private.plan_suggestion_try(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;

COMMIT;
