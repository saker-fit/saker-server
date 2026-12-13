# Codex Supabase MCP

Codex MCP configuration is user-level configuration. Keep the Supabase MCP
server entry in `~/.codex/config.toml`, not in `supabase/config.toml`.

The Supabase MCP server for this repo must point at project ref
`yhjrpgjglzzwgzvffjmv`.

## Setup

Run:

```bash
codex mcp add supabase --url https://mcp.supabase.com/mcp?project_ref=yhjrpgjglzzwgzvffjmv
codex mcp login supabase
```

The expected `codex mcp list` entry is:

```text
Name      Url                                                            Status   Auth
supabase  https://mcp.supabase.com/mcp?project_ref=yhjrpgjglzzwgzvffjmv  enabled  OAuth
```

Inside interactive Codex, `/mcp` should show the same authenticated Supabase
server. In non-interactive sessions, verify by running `codex mcp list` and by
calling the Supabase MCP project URL tool. It should return:

```text
https://yhjrpgjglzzwgzvffjmv.supabase.co
```

## Agent Skills

Install the Supabase agent skills for repo-local guidance:

```bash
npx skills add supabase/agent-skills
```

This installs:

- `.agents/skills/supabase/SKILL.md`
- `.agents/skills/supabase-postgres-best-practices/SKILL.md`
- `skills-lock.json`

Review skills before using them; they run with full agent permissions.

## Secret Rules

Do not commit Supabase private credentials. In particular,
`SUPABASE_SERVICE_ROLE_KEY` must stay out of frontend env files, `VITE_*`
variables, `NEXT_PUBLIC_*` variables, and committed files.
