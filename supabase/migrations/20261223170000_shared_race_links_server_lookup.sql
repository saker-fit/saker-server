-- The website's server looks up a shared race link, instead of anyone holding the public key.
--
-- shared_event(uuid) (20261222210000, 20261222210200) runs with the owner's rights, and it was the
-- only such function that callers without an account could run. The page https://saker.fit/event/<id>
-- is rendered on the website's server, so the server can ask with its own key.
--
-- The body is unchanged. A server call has no signed-in person, so a RunSignup race still gives
-- NULL there. Signed-in people still get the race in the app.
--
-- Until the website with the server lookup is deployed, its event page shows its general text.
-- Undo: grant EXECUTE to anon and revoke it from service_role.
BEGIN;

SET LOCAL lock_timeout = '10s';

REVOKE ALL ON FUNCTION public.shared_event(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shared_event(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.shared_event(uuid) IS
  'The published race behind a shared event link: name, date, place, listing source and link, plus '
  'the catalogue race for the app. Never the owner, a result or typed text; NULL when there is no '
  'published race, and for a RunSignup race when no one is signed in. For signed-in people and the '
  'website''s server only.';

COMMIT;
