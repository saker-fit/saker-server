# Website `supabase/` folder

The shared Saker database is owned by the app repository
(`sakerpro-android/supabase/migrations`). That is the only migration source for
production.

The files in `migrations/` here were applied by hand between March and July 2026 and are kept
for history and for the tests that read them. Some of them describe weaker rules than production
(a public avatar bucket, an anonymous share-token resolver, a wide `official_events` read
policy). `20261205040000_neutralize_website_only_migrations.sql` restores the production rules
when this folder is replayed into a fresh local environment.

- Never run `supabase db push` or `supabase db reset --linked` from this repository against the
  production project.
- Write new database changes in the app repository.
- Never edit an applied migration file.
