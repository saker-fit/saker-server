# Security review of following across servers

As of December 8, 2026. An independent reviewer, who had not seen how the
feature was designed, read the code and attacked two test servers. This file
lists what was found and what was done about it. It has not been reviewed a
second time after the fixes, and the feature has never run on the open
internet under load.

## Found and fixed

| # | Finding | Fix |
| --- | --- | --- |
| H1 | One unauthenticated request could end anyone's existing follow | Unconfirmed requests live in their own table and can never touch a confirmed follow |
| H2 | Any server could create unlimited stand-in accounts, requests and notifications | Limits per server, per target and in total; an operator blocklist (`saker_fed.blocked_origins`); stand-ins with no follows are removed |
| H3 | One slow server stalled the whole background worker | A hard deadline on every request, a time budget per pass, a failing server is skipped for the rest of the pass, every item is isolated |
| H4 | Whoever took over a username inherited that name's accepted follows | A person is identified by their server's permanent id, not their name; a new holder of a name starts from nothing |
| H5 | Stand-in accounts were only protected from sign-in by an accident | Stand-ins are marked as non-email accounts, banned from sign-in, with random names; tested that no session can be obtained |
| M1 | A followed server could grow stored posts without limit | Only the newest 50 posts per follow are kept |
| M2 | A malformed post from another server broke the feed for its followers | Every post is cleaned on arrival: known fields only, every value type-checked |
| M3 | Unconfirmed requests never expired; answers revealed who exists | Requests expire after an hour or six tries; the answer is always the same |
| M4 | A local user could block a specific remote person and stall the worker | Stand-in names are random; failures are contained |
| L1 | The hourly comment limit did not limit | Likes and comments are counted per hour in their own table |
| L3 | Picture links lasted six hours | One hour |
| L4 | Pictures could point at any host | Only links on the post's own server are kept |
| L5 | A local commenter could pose as someone from another server | Local authors are shown by username, which cannot contain "@" |
| L6 | http servers were accepted by https servers | The scheme must match |
| L7 | The off switch only stopped the worker | Every server-facing function checks the switch |
| L8 | Nothing was ever cleaned up | Housekeeping runs on every pass |

Also fixed: a follow whose account is deleted now tells the other server.

## Changed after the review

The review looked at a design where other servers called database functions
directly through the Data API, and the worker proved itself with a key. That
has been replaced, because Saker's own database rule forbids privileged
functions that an anonymous caller can run:

- Other servers now reach this one only through the Saker API
  (`POST /api/v1/follow-federation/...`), which checks the shape of every
  request, limits the rate, and never passes on a database error.
- The functions moved from `public` to `saker_fed` and can be run only by the
  Saker API's restricted database role (`saker_semantic`), which can read or
  change no table. The worker key is gone.
- The rules start switched off and stay off if the setting is missing.

A second independent reviewer then attacked this arrangement on two test
servers. No way to read private data, run a function through the Data API or
inject SQL was found. It found one high, four medium and six low problems,
all about slowing or blocking federation:

| | Problem | What was done |
|---|---|---|
| High | Twenty made-up follow requests naming servers that never answer used up every worker pass, delaying real follows and dropping likes and comments | Each kind of work has its own time limit, several servers are worked on at once, a server that fails rests for five minutes, and a follow request is checked the moment it arrives |
| Medium | Made-up requests filled the per-person and server-wide limits, so real follows were dropped without a word | A request whose server cannot be reached is refused at once instead of waiting; a waiting request keeps its own token |
| Medium | All servers shared one request limit | Limits are per follow (its token) and per asking server |
| Medium | A server could use several spellings of its address (trailing dot, default port, bare address) to slip past limits and the block list | One spelling is accepted; blocking a server also blocks the names under it; a daily limit across all servers on new stand-in accounts |
| Medium | The kit switched federation on for any setting other than `false`, and a wrong setting stopped the API from starting | On only for exactly `true`; wrong settings leave the API running with federation off |
| Low | Housekeeping could delete very many stand-in accounts in one statement | 200 per pass |
| Low | Applying the rules could queue behind a long transaction and hold up sign-ins; three columns had no index | A five-second lock limit, and the indexes |
| Low | The off switch was not checked when confirming a follow or fetching posts | It is now. Unfollowing still works while off, on purpose |
| Low | A post with an impossible date stopped the whole fetch | Such posts and comment times are dropped |
| Low | A follow that could never be delivered was retried for ever | It ends after about two days |

Left as they are:

- **The Saker API's database role can run the worker functions too**, not
  only the six that other servers use. Anything else that used that role
  could list follow tokens. On Saker Cloud the same role already serves the
  API's other database work, and nothing but the API has its password.
- **Someone who keeps sending made-up follow requests can slow new follows
  from other servers** for as long as they keep it up. Follows that already
  exist are not affected. Replaying the attack with servers that accept a
  connection and never answer was reasoned through, not re-run.
- **Nested parts of a post from another server** (exercise previews, heart
  rate zones) are only checked for their outer shape.
- **A slow name lookup** can hold one of the API's lookup threads for a while.

The fixes were re-tested. They have not had a third review.

## Known and accepted for now

- **The server's JWT secret is copied into the database** (`saker_fed.settings`)
  to sign picture links. No API role can read it, but it is in every database
  backup. Treat backups as secret. A dedicated signing key would be better.
- **Whether a username exists can be learned** by a server that asks to follow
  it, because this server calls back only for real people.
- **A comment's "mine" flag comes from the other server.** A hostile server
  could mark any comment on its own posts as yours. It is display only.
- **A server can make the worker send its fixed request to any public
  address** by naming it in its discovery document. The request carries only
  that follow's own token.
- Two unroutable IPv6 ranges (`2001:10::/28`, `3fff::/20`) pass the public
  address check in `federation-public-fetch.ts`.

## Not checked

Real TLS and DNS rebinding outside the test network, behaviour under real
load, moderation-hidden posts through a pull, account deletion on the
followed side, and applying the rules to a database with large existing data.

## Blocking a server

```bash
docker compose exec db psql -U postgres -c \
  "insert into saker_fed.blocked_origins (origin) values ('https://bad.example')"
```
