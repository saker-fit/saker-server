# Saker Community Server

Run your own server for the [Saker](https://saker.fit) fitness app. Your
account and your tracking data (workouts, food, the planner, weight, health
and the rest) live on your own machine instead of Saker Cloud. You use the
normal Saker app from the App Store or Google Play: on the sign-in screen tap
**Use my own server** and enter your server's address.

> **Already running a server? If you ever restored a backup with version
> 0.10.2 or older, run `./update.sh` now.** That version's restore left the
> database more open than it should be. Version 0.11.0 closes it by itself the
> first time it starts, and your data stays as it is. See
> [If you ever restored a backup](server/community/README.md#if-you-ever-restored-a-backup).

What you get:

- The full app on your own data, with the same features as Saker Cloud.
- The Saker website for your server (optional).
- Built-in AI with your own Anthropic API key (optional), or Saker Pro bought
  in the app.
- Following people on other Saker servers, including saker.fit, when your
  server has a public address.
- Backups, restore and updates from the command line.

## Try it on your own computer

You need Docker Desktop (Windows or macOS) or Docker on Linux, and git. On
Windows, run these in **Git Bash** (it comes with Git for Windows).

```bash
git clone https://github.com/saker-fit/saker-server.git
cd saker-server/server/community
./setup.sh --quick-tunnel     # press Enter for the defaults
./start.sh                    # the first start takes 10 to 20 minutes
```

`start.sh` ends by printing an address like
`words-words-words.trycloudflare.com`. In the Saker app tap **Use my own
server**, enter that address, tap **Check server**, then **Use this server**,
close and reopen Saker, and sign up.

The quick tunnel is free and needs no account, no domain and no open ports,
but its address changes whenever the tunnel or the computer restarts (run
`./start.sh` again for the new one; data is kept). For an address that never
changes, use Tailscale Funnel (free) or your own domain: see below.

## Let your AI assistant set it up

Open an AI coding agent (Claude Code, Codex or similar) on the computer that
will run the server and tell it:

```text
Set up a Saker Community Server on this computer by following
https://github.com/saker-fit/saker-server/blob/main/AGENTS.md
(clone the repository, then read AGENTS.md in it). Ask me before installing
anything or answering the optional questions, and never show me the .env file.
```

[AGENTS.md](AGENTS.md) walks the agent through choosing how phones reach the
server, checking Docker, setting up, checking it works and connecting the
app, and what to do when something fails.

## All the ways to run it

| Way | Who can reach it | Needs | Setup |
| --- | --- | --- | --- |
| Quick tunnel | Anyone with the address | Nothing extra; address changes on restart | `./setup.sh --quick-tunnel` |
| Tailscale Funnel | Anyone with the address | A free Tailscale account | `./setup.sh --tailscale-funnel` |
| Private Tailscale | Only your own devices | Tailscale on the server and every phone | `./setup.sh --tailscale` |
| Your own domain | Anyone with the address | A domain, ports 80 and 443 open; HTTPS is automatic | `./setup.sh` |
| Your own domain, no open ports | Anyone with the address | A domain on Cloudflare (free plan) and a Cloudflare Tunnel token | `./setup.sh --cloudflare-tunnel` |
| Your own reverse proxy | Anyone with the address | A proxy that serves HTTPS for your domain | `./setup.sh --behind-proxy` |

No domain? Use the quick tunnel to try it and Tailscale Funnel to keep it.
Have a domain? Use it directly if you can open ports 80 and 443, or through a
Cloudflare Tunnel if you can't.

Following people on other servers works with a fixed public address
(Tailscale Funnel, your own domain or a tunnel), not with the quick tunnel or
private Tailscale. The full manual, with backups, restore, updates and the
website, is [server/community/README.md](server/community/README.md).

A server for keeps wants a machine that stays on: 4 GB of memory, 2 cores and
40 GB of disk.

## What is in this repository

| Folder | What it is |
| --- | --- |
| `server/community` | The Docker Compose kit and its scripts |
| `server/saker-api` | The Saker API (AI, following across servers, weather) |
| `server/self-host` | Pinned image versions and the parts taken from Supabase's self-hosting setup |
| `supabase` | The database changes and server functions |
| `custom_components`, `hacs.json` | The [Home Assistant](HOME_ASSISTANT.md) integration |
| `website` | The Saker website, built for your server |

The Saker app itself is not in this repository.

## Licence

Copyright (C) 2026 the Saker authors.

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU Affero General Public License as published by the Free
Software Foundation, version 3. It comes with no warranty. See
[LICENSE](LICENSE). If you run a changed version for other people, the AGPL
asks you to offer them its source. Third-party parts keep their own licences:
see [NOTICE.md](NOTICE.md).

"Saker" and the Saker logo are the names and marks of the Saker app. The
licence covers the code, not the right to present a changed server as Saker
Cloud.
