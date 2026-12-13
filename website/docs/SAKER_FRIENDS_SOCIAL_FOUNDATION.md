# Saker Friends Social Foundation

P1-A keeps friend management in `app.saker.fit/settings` as the canonical surface. Arena room quick add/invite is a P1-B handoff.

## Schema and RLS

- Reuses the shared social graph:
  - `public.user_follows` with `status in ('pending', 'accepted')`
  - `public.user_blocks`
  - `public.user_profiles.username`, `display_name`, and `avatar_url`
- An accepted `user_follows` row in either direction is the friendship edge. This matches the Arena/mobile `saker_are_friends(user_a, user_b)` contract and avoids a parallel friendship table.
- Friend request actions are RPC-only for normal clients:
  - `search_friend_candidates(query text)`
  - `send_friend_request(target_user_id uuid)`
  - `accept_friend_request(request_id uuid)`
  - `decline_friend_request(request_id uuid)`
  - `cancel_friend_request(request_id uuid)`
  - `remove_friend(target_user_id uuid)`
  - `block_user(target_id uuid)`
  - `unblock_user(target_id uuid)`
- List RPCs only read the authenticated user's own graph:
  - `list_incoming_friend_requests`
  - `list_outgoing_friend_requests`
  - `list_friends`
  - `list_blocked_users`
- RLS remains enabled. Users can select only follow rows where they are `follower_id` or `following_id`, and block rows where they are `blocker_id`.

## Privacy Defaults

`user_privacy_settings` remains private by default:

- `activity_visibility = 'private'`
- `arena_presence_visible = false`
- `allow_friends_arena_invites = false`
- `allow_friend_search_by_handle = false`

No public Arena active presence is written in P1-A. The Settings UI only stores the user's opt-in preference for future Arena presence/invite behavior.

## Search Limits

Friend search is intentionally scoped:

- Exact `@handle` lookup only when the target opted into `allow_friend_search_by_handle`.
- Direct UUID/Saker ID lookup is not exposed by friend search.
- No wildcard display-name search.
- No email search in P1-A.
- Blocked users and users who blocked the viewer are omitted.
- Suspended social accounts are omitted.
- Results return minimal profile data: `user_id`, `display_name`, `handle`, `avatar_url`, `relationship_state`, and pending `request_id` when relevant.
- Signed-out and anonymous Supabase users cannot execute the RPC. The app treats anonymous users as guests and shows account prompts before any persistent profile lookup.

## Settings Surface

`/settings#connections` supports:

- search by exact `@handle`
- send friend request
- incoming requests: accept, decline, block
- outgoing requests: cancel, block
- current friends: remove, block
- blocked accounts: unblock

`/settings#privacy` supports:

- activity visibility
- show Arena active status to friends
- allow friends to invite me to Arena rooms
- allow friend search by handle

## Arena P1-B Handoff

Arena room pages should consume the accepted-friend contract rather than adding a new graph. P1-B quick add/invite should:

- use `saker_are_friends(user_a, user_b)` for friend checks
- use the same production RPC names as Settings: `search_friend_candidates`, `send_friend_request`, and `accept_friend_request`
- respect `allow_friends_arena_invites`
- respect `arena_presence_visible` before rendering active status
- keep high-frequency presence in Arena-specific realtime/session infrastructure, not in the Settings friendship tables

## Production Verification

Run `supabase/verification/friends_social_foundation.sql` against the target Supabase project after deployment. The checklist verifies:

- `search_friend_candidates` and friend mutation/list RPCs exist.
- `authenticated` can execute friend RPCs and `anon`/`public` cannot.
- RLS is enabled on `user_follows` and `user_blocks`.
- policies scope graph reads to the authenticated owner.
- no unrestricted public table grants are present.
- an authenticated exact-handle smoke test can execute, while an anonymous JWT smoke test fails with SQLSTATE `28000`.

If production returns `PGRST202`, schema-cache function-missing errors, or permission errors, Settings logs a safe `friend_search` diagnostic with the Supabase project reference only outside production. Users see only temporary-unavailable copy.
