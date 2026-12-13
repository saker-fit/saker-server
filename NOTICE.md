# Third-party parts

| Path | From | Licence |
| --- | --- | --- |
| `server/self-host/upstream` | Supabase self-hosting files (supabase/supabase, `docker/`) | Apache-2.0, see `server/self-host/upstream/LICENSE` |
| `server/self-host/storage-security` | Patches to Supabase Storage's upload parser (busboy) | See `server/self-host/storage-security/LICENSE` and `NOTICE.md` there |

The Docker images the kit runs (Postgres, GoTrue, PostgREST, Supabase Storage,
imgproxy, Edge Runtime, Caddy) are downloaded from their publishers when the
server starts and keep their own licences. Packages the Saker API and the
website install are listed in their `package.json` and lock files.

Exercise, template and equipment lists in `server/community/seed` are part of
Saker and are covered by this repository's licence.
