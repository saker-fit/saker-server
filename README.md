# Saker Community Server

Run your own server for the [Saker](https://saker.fit) fitness app. Your
account and your tracking data (workouts, food, the planner, weight, health
and the rest) live on your own machine instead of Saker Cloud. You use the
normal Saker app from the App Store or Google Play: on the sign-in screen tap
**Use my own server** and enter your server's address.

What you get:

- The full app on your own data, with the same features as Saker Cloud.
- The Saker website for your server (optional).
- Built-in AI with your own Anthropic API key (optional), or Saker Pro bought
  in the app.
- Following people on other Saker servers, including saker.fit, when your
  server has a public address.
- Backups, restore and updates from the command line.

## Start

Set-up, the three ways for phones to reach the server (Tailscale for a
private one, your own domain, or a tunnel), backups and updates are in
[server/community/README.md](server/community/README.md).

```bash
git clone https://github.com/saker-fit/saker-server.git saker-server
cd saker-server/server/community
./setup.sh --tailscale     # or ./setup.sh, or ./setup.sh --behind-proxy
./start.sh
```

For the website, answer `../../website` when `setup.sh` asks for the website
folder.

## Set it up with an AI agent

Give one of these prompts to an AI coding agent (Claude Code, Codex or
similar) running on the Linux machine that will be the server. You need a
Linux machine (or Windows with WSL2) with 4 GB of memory, 2 cores and 40 GB
of disk. The agent will ask you for anything only you can do, such as signing
in to Tailscale or changing DNS.

### Without a domain (free, private, Tailscale)

Only your own devices with Tailscale can reach the server. People on other
servers can't follow anyone on it.

```text
Set up a Saker Community Server on this Linux machine, private through Tailscale.
1. Install Docker Engine and the Docker Compose plugin if they are missing, and git.
2. Clone https://github.com/saker-fit/saker-server.git and read
   server/community/README.md before running anything. Follow it.
3. Install Tailscale and run `sudo tailscale up`; tell me to sign in. Then tell me to
   turn on MagicDNS and HTTPS Certificates in the Tailscale admin console (DNS page)
   and wait until I confirm.
4. In server/community run `./setup.sh --tailscale`, then `sudo tailscale serve --bg 8000`,
   then `./start.sh`. Ask me before answering the optional questions (email, AI key, website).
5. Run `./backup.sh --schedule` for nightly backups, and remind me to copy backups off
   this machine.
6. Tell me the exact address (like name.tailXXXX.ts.net) to enter in the Saker app under
   "Use my own server", and that each phone needs the Tailscale app signed in to my account.
Never print or share the values in .env.
```

### With your own domain

Anyone with the address can reach the server, and following people on other
servers works. You need a domain (about $10 a year) and either ports 80 and
443 open to this machine, or a Cloudflare Tunnel.

```text
Set up a Saker Community Server on this Linux machine at my domain: <fit.example.com>.
1. Install Docker Engine and the Docker Compose plugin if they are missing, and git.
2. Clone https://github.com/saker-fit/saker-server.git and read
   server/community/README.md before running anything. Follow it.
3. Ask me which way the internet reaches this machine:
   a) Direct: tell me to point an A/AAAA record for the domain at this machine's public
      address and forward ports 80 and 443 on my router to it. Check DNS resolves, then in
      server/community run `./setup.sh` and `./start.sh` (it gets the HTTPS certificate).
   b) Cloudflare Tunnel (no open ports; the domain must be on Cloudflare): install
      cloudflared, help me create a tunnel that sends the domain to http://127.0.0.1:8000,
      start it as a service, then run `./setup.sh --behind-proxy` and `./start.sh`.
   Ask me before answering the optional questions (email, AI key, website).
4. Run `./backup.sh --schedule` for nightly backups, and remind me to copy backups off
   this machine.
5. Open https://<domain>/ to confirm it answers, then tell me to enter the domain in the
   Saker app under "Use my own server".
Never print or share the values in .env.
```

## What is in this repository

| Folder | What it is |
| --- | --- |
| `server/community` | The Docker Compose kit and its scripts |
| `server/saker-api` | The Saker API (AI, following across servers, weather) |
| `server/self-host` | Pinned image versions and the parts taken from Supabase's self-hosting setup |
| `supabase` | The database changes and server functions |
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
