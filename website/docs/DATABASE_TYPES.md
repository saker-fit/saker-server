# Database types and the schema check

The website talks to a database it does not own. Its tables, columns and
functions are defined in the backend repository (`saker-fit/saker-server`,
`supabase/migrations`). This page explains how the website keeps an accurate
picture of that schema and how a mismatch is caught before it reaches a page.

## The three files

| File | What it is |
| --- | --- |
| `lib/supabase/schema-snapshot.json` | Names and types of every public table, column, enum and callable function in **production**. No rows. One table per line, so diffs are readable. |
| `lib/supabase/database.types.ts` | TypeScript types generated from the snapshot. Do not edit. |
| `scripts/db-drift-allowlist.json` | Names the code uses on purpose although production does not have them, each with a reason. |

The snapshot records the latest applied migration and the date it was captured.

## The check: `npm run check:db`

Reads the website's source and fails when it names something the snapshot does
not have:

- a table in `.from("…")`;
- a column in a `.select("…")` string, including embedded tables, or as the
  first argument of a filter or sort (`.eq`, `.gte`, `.in`, `.order`, …);
- a function in `.rpc("…")`, and the argument names passed to it.

It needs no database and no credentials, and runs in CI after lint.

What it does not see: a table or function name held in a variable, and the keys
of an insert or update. It leaves those unchecked instead of guessing. The typed
clients (below) cover part of that gap.

If the check fails after a deliberate backend change, refresh the snapshot. If
the name is meant to be missing for now, add it to the allowlist with the
reason. An allowlist entry that no longer matches anything also fails the check,
so the list cannot go stale.

## Refreshing the snapshot

Do this after the backend applies migrations to production.

1. Run `scripts/db-schema-snapshot.sql` against **production**, read-only (the
   Supabase SQL editor works), and save the single JSON result to a file.
2. `npm run db:snapshot -- <that file>`. It rewrites the snapshot and the types,
   and prints anything that is no longer in the database.
3. `npm run check:db` and `npm run typecheck`, then commit the three files.

Capture from production, not from a local replay of the backend's `main`
branch: `main` can hold migrations that are written but not applied. On
2026-11-14 that was `20261108140000` (food catalog).

## Typed clients

`createSupabaseServerClient()`, `createSupabaseBrowserClient()` and
`createSupabaseAdminClient()` (service role, used by `/ops`) are typed with
`Database`, so a query written directly on them is checked by TypeScript:
table names, selected columns, filter columns, insert and update payloads, and
function names and arguments.

Things to know:

- A `bigint` column is typed `number`. When an ID arrives as text, pass it with
  `bigintId()` from `lib/supabase/typed.ts`, which keeps it a string on the wire.
- A function that production does not have yet is called with
  `rpcNotInSnapshot()`. The check finds every such call and requires an
  allowlist entry; when a later snapshot includes the function, that entry
  fails the check and the call becomes a normal typed one.
- A json or jsonb column does not accept an interface or a
  `Record<string, unknown>` as `Json`. Pass such a value with `asJson()`.
- A table or function whose name is chosen at run time (a list of tables
  counted the same way, a set of moderation functions) goes through
  `fromTableByName()` or `rpcByName()`. The name must exist; columns and
  arguments are not checked.

Much existing code passes the client around as a loose `{ from: … }` type, which
switches the checking off for that code. `npm run check:db` still covers it.
New loaders should take the typed client, or use `Tables<"workouts">` for their
row types.

`database.types.ts` has the same shape as the output of
`supabase gen types typescript`, so the official generator can replace it later.
Differences today: relationships are not listed, and a function's return value
is typed only when it is a plain scalar.

## The vendored API client

`vendor/api-client` is a copy of the Saker API's client from the backend
repository, pinned to one commit of its `main` branch.

To refresh it: `node scripts/vendor-saker-api-client.mjs <clone> <commit>`,
review the diff, then set the same commit in `scripts/build-saker-api-client.mjs`.
The build refuses a snapshot whose commit it has not been told about, so a
re-vendor is always a deliberate two-step.
