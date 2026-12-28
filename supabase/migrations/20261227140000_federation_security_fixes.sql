-- Forward only: findings of the December 24, 2026 review of self-hosting and federation.
--
-- 1. Clubs on other servers: the club's server could turn a member's "share my activity" on by
--    saying so in an answer, and this server then sent that member's monthly totals there. Only
--    the member, on this server, can turn it on now; the club's server can only report it off.
--      saker_fed.api_club_viewer_after       gains p_consent: what the member asked for, if
--                                            they changed it in this request (else NULL).
--      saker_fed.api_club_worker_membership_result
--                                            accepts only "off" from the club's server.
-- 2. Account moves: a page is at most 16 MB, and one account moves at most 250,000 rows or 1 GB
--    a day (private.account_move_usage), so a made-up move cannot fill a server's disk.
-- 3. Personal access keys end when the account's password changes, so a key made by someone who
--    briefly had the account stops working once its owner takes it back.
--
-- Older Saker API versions call api_club_viewer_after without p_consent; that still works (it
-- then never turns sharing on). No stored rows change.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. ---------------------------------------------------------------------------------------------
DROP FUNCTION saker_fed.api_club_viewer_after(uuid, uuid, jsonb);
CREATE FUNCTION saker_fed.api_club_viewer_after(
  p_user uuid, p_membership_id uuid, p_answer jsonb, p_consent boolean DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_share jsonb := coalesce(p_answer -> 'membership' -> 'share_activity', p_answer -> 'share_activity');
BEGIN
  IF jsonb_typeof(p_answer) <> 'object' THEN RETURN; END IF;
  UPDATE saker_fed.club_memberships m
     -- On only when the member asked for it in this request and the club's server agreed;
     -- off whenever either says so.
     SET share_activity = CASE
           WHEN p_consent IS FALSE OR v_share = 'false'::jsonb THEN false
           WHEN p_consent IS TRUE AND v_share = 'true'::jsonb THEN true
           ELSE m.share_activity END,
         club = CASE WHEN jsonb_typeof(p_answer -> 'club') = 'object'
                     THEN m.club || saker_fed.clean_club(p_answer -> 'club') ELSE m.club END
   WHERE m.id = p_membership_id AND m.user_id = p_user;
END
$$;
REVOKE ALL ON FUNCTION saker_fed.api_club_viewer_after(uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION saker_fed.api_club_viewer_after(uuid, uuid, jsonb, boolean) TO saker_semantic;

-- Re-created from 20261213130000_club_federation_fixes.sql with only the sharing line changed.
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_membership_result(
  p_membership_id uuid, p_outcome text, p_answer jsonb DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row saker_fed.club_memberships;
  v_status text := p_answer ->> 'status';
  v_share jsonb := p_answer -> 'share_activity';
BEGIN
  SELECT * INTO v_row FROM saker_fed.club_memberships m WHERE m.id = p_membership_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- A leave reports 'left' or 'leave_failed'; any other result belongs to a request or sync
  -- that was already under way. While leaving, only the leave's own result counts, so a sync
  -- that finishes after the member pressed Leave cannot end the row before the club's server
  -- was told. A leave result for a row that is no longer leaving is stale too.
  IF (v_row.status = 'leaving') <> (p_outcome IN ('left', 'leave_failed')) THEN
    RETURN;
  END IF;

  IF p_outcome = 'left' THEN
    -- Told; nothing more to tell (its trigger is skipped).
    UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
    DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
    RETURN;
  END IF;

  IF p_outcome IN ('failed', 'leave_failed') THEN
    UPDATE saker_fed.club_memberships m
       SET attempts = m.attempts + 1,
           last_error = left(coalesce(p_answer ->> 'error', 'unreachable'), 200)
     WHERE m.id = p_membership_id;
    -- A server that stays unreachable for a leave is given up on (its trigger is skipped).
    IF p_outcome = 'leave_failed' AND v_row.attempts + 1 >= 8 THEN
      UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
      DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
    END IF;
    -- So is a request that could never be delivered (about two days of tries).
    UPDATE saker_fed.club_memberships m SET status = 'ended', end_reason = 'club_server_unreachable'
     WHERE m.id = p_membership_id AND m.status = 'requesting' AND m.attempts >= 50;
    RETURN;
  END IF;

  IF p_outcome = 'delivered' THEN
    UPDATE saker_fed.club_memberships m
       SET status = 'waiting', attempts = 0, last_error = NULL, checked_at = NULL
     WHERE m.id = p_membership_id AND m.status = 'requesting';
    RETURN;
  END IF;

  -- p_outcome = 'synced'. Everything the club's server sent is checked first.
  IF v_status IN ('member', 'waiting') THEN
    UPDATE saker_fed.club_memberships m
       SET status = v_status,
           attempts = CASE WHEN v_status = 'member' THEN 3 ELSE least(m.attempts + 1, 5) END,
           last_error = NULL,
           end_reason = NULL,
           -- Only the member, on this server, turns sharing on. The club's server may only
           -- report it off ('saker' 20261227140000).
           share_activity = CASE WHEN v_share = 'false'::jsonb THEN false ELSE m.share_activity END,
           club = CASE WHEN jsonb_typeof(p_answer -> 'club') = 'object'
                       THEN m.club || saker_fed.clean_club(p_answer -> 'club') ELSE m.club END
     WHERE m.id = p_membership_id;
  ELSE
    UPDATE saker_fed.club_memberships m
       SET status = 'ended',
           last_error = NULL,
           end_reason = CASE WHEN p_answer ->> 'reason' ~ '^[a-z_]{1,48}$' THEN p_answer ->> 'reason'
                             ELSE 'club_ended' END
     WHERE m.id = p_membership_id;
  END IF;
END
$$;

-- 2. ---------------------------------------------------------------------------------------------
CREATE TABLE private.account_move_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  rows_count bigint NOT NULL DEFAULT 0,
  bytes bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
ALTER TABLE private.account_move_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.account_move_usage FROM PUBLIC, anon, authenticated, service_role;

-- Re-created from 20261223111000_account_moves.sql with only the size limits added.
CREATE OR REPLACE FUNCTION public.account_move_import(p_move bigint, p_section text, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _claims text := current_setting('request.jwt.claims', true);
  _section record;
  _row jsonb;
  _result text;
  _added integer := 0;
  _existing integer := 0;
  _skipped integer := 0;
  _reasons jsonb := '{}'::jsonb;
  _bytes bigint;
  _day_rows bigint;
  _day_bytes bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.account_moves AS m WHERE m.id = p_move AND m.user_id = _caller) THEN
    RAISE EXCEPTION 'Unknown move' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO _section FROM private.account_move_sections() AS s WHERE s.section = p_section;
  IF NOT FOUND OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'Unknown section or page' USING ERRCODE = '22023';
  END IF;
  -- One page at a time per person.
  PERFORM pg_advisory_xact_lock(hashtextextended('account_move:' || _caller::text, 0));
  -- A page and a day's moving have a size limit ('saker' 20261227140000): a move brings a
  -- lifetime of data, but no account needs more than this in one day.
  _bytes := octet_length(p_rows::text);
  IF _bytes > 16777216 THEN
    RAISE EXCEPTION 'Page too large' USING ERRCODE = '54000';
  END IF;
  INSERT INTO private.account_move_usage AS u (user_id, day, rows_count, bytes)
  VALUES (_caller, current_date, jsonb_array_length(p_rows), _bytes)
  ON CONFLICT (user_id, day) DO UPDATE
     SET rows_count = u.rows_count + EXCLUDED.rows_count, bytes = u.bytes + EXCLUDED.bytes
  RETURNING u.rows_count, u.bytes INTO _day_rows, _day_bytes;
  IF _day_rows > 250000 OR _day_bytes > 1073741824 THEN
    RAISE EXCEPTION 'Daily moving limit reached; try again tomorrow' USING ERRCODE = 'P0001', HINT = 'account_move_daily_limit';
  END IF;
  FOR _row IN SELECT r.value FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(value, place) ORDER BY r.place LOOP
    BEGIN
      _result := private.account_move_row(_caller, p_move, p_section, _section.table_name, _section.key_column, _row);
    EXCEPTION WHEN unique_violation THEN
      _result := 'existing';
    WHEN OTHERS THEN
      -- Trouble with the server itself is for the phone to try again, not a row to drop.
      IF left(SQLSTATE, 2) IN ('40', '53', '55', '57', '58', 'XX') THEN
        RAISE;
      END IF;
      _result := 'skipped';
      _reasons := _reasons || jsonb_build_object(SQLSTATE, COALESCE((_reasons ->> SQLSTATE)::integer, 0) + 1);
    END;
    PERFORM set_config('request.jwt.claims', _claims, true);
    CASE _result
      WHEN 'added' THEN _added := _added + 1;
      WHEN 'existing' THEN _existing := _existing + 1;
      WHEN 'skipped' THEN _skipped := _skipped + 1;
      ELSE NULL;
    END CASE;
  END LOOP;
  RETURN jsonb_build_object('added', _added, 'existing', _existing, 'skipped', _skipped, 'reasons', _reasons);
END;
$function$;

-- 3. ---------------------------------------------------------------------------------------------
CREATE FUNCTION private.personal_keys_end_on_password_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM private.personal_access_keys AS k WHERE k.user_id = NEW.id;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.personal_keys_end_on_password_change() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER personal_keys_end_on_password_change
  AFTER UPDATE OF encrypted_password ON auth.users
  FOR EACH ROW
  WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
  EXECUTE FUNCTION private.personal_keys_end_on_password_change();

COMMIT;
