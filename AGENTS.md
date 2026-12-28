# Setting up a Saker Community Server: instructions for AI agents

You are helping someone run their own server for the Saker fitness app and
connect the Saker phone app to it. Follow these steps in order. Work in this
repository's `server/community` folder. The full manual is
[server/community/README.md](server/community/README.md); read it if
something here is unclear.

## Rules

- Never print, paste, upload or summarise the contents of `server/community/.env`
  or of any backup. They hold the server's secrets.
- Never delete `.env`, and never run `./setup.sh` again once `.env` exists. New
  secrets lock every account out. To change a setting, edit that one line in
  `.env` and run `./start.sh`.
- Never run `docker compose down -v` or delete Docker volumes: that erases
  every account and all data.
- Ask the person before you install software, open router ports, change DNS,
  or answer the optional questions in `setup.sh` (sign-ups, email, AI key,
  weather key, website). Signing in to accounts (Tailscale, Cloudflare, a domain registrar)
  is always the person's job.
- Do not change files in this repository. If a script fails, read its message
  and the logs, fix the cause on the machine (for example start Docker), and
  run the script again. If it still fails, stop and tell the person what failed.

## 1. Ask which kind of server they want

Phones only talk to a Saker server over HTTPS at a name, never at a bare IP
address such as `192.168.1.50`. Ask the person which of these fits and
recommend the first one to someone who just wants to try it:

| Choice | Good for | Needs | Setup flag |
| --- | --- | --- | --- |
| **Quick try on this computer** | Trying it in about 15 minutes | Nothing but Docker. No account, no domain | `--quick-tunnel` |
| **Keep it, free, fixed address** | One person or a family, for good | A free Tailscale account | `--tailscale-funnel` |
| **Private, only my devices** | Nothing reachable from the internet | Tailscale on the computer and on every phone | `--tailscale` |
| **My own domain, ports open** | A domain they own, on a machine where they can forward ports 80 and 443 | DNS pointing at the machine | none |
| **My own domain, no open ports** | A domain they own, on a home connection where ports can't be opened | The domain on Cloudflare (free plan) | `--cloudflare-tunnel` |

If they have no domain, recommend the quick try to test and Tailscale Funnel
to keep it. If they have a domain, ask whether they can forward ports 80 and
443 on their router to this machine; if not, or they don't know, use the
Cloudflare Tunnel way (the domain's DNS must be on Cloudflare).

Tell them the trade-off of the quick try: its address (something like
`words-words-words.trycloudflare.com`) changes every time the tunnel or the
computer restarts, and each phone must then enter the new address and sign
in again. Data on the server is kept. Cloudflare offers quick tunnels for
testing only.

## 2. Check the computer

- Memory: 4 GB free for the server (8 GB total or more is comfortable), 2
  cores, 40 GB free disk.
- **Windows:** Docker Desktop (with the WSL 2 engine) and Git for Windows. Run
  every command below in **Git Bash**, not PowerShell or cmd. Docker Desktop
  must be running.
- **macOS:** Docker Desktop, running. Use Terminal.
- **Linux:** Docker Engine with the Docker Compose plugin, git and openssl. If
  `docker ps` needs sudo, add the user to the `docker` group or use sudo.

Check with:

```bash
docker version && docker compose version && git --version && openssl version
```

If Docker is missing, tell the person where to get it
(https://docs.docker.com/get-docker/) and wait. Installing Docker Desktop
needs them to click through an installer and often a restart.

If this computer already runs a Saker server from another folder, `setup.sh`
notices, gives the new one its own Docker project name and local ports, and
prints them. Use the port it prints wherever these steps say 8000.

## 3. Get the code

```bash
git clone https://github.com/saker-fit/saker-server.git
cd saker-server/server/community
```

## 4. Set up and start

Pick the line for the choice from step 1. `setup.sh` asks a few questions;
the defaults are fine for a test server. Ask the person before answering the
optional ones (email, Anthropic API key, OpenWeatherMap key, website); leave
them empty if they don't know. For the website, the folder is `../../website`.

`setup.sh` also asks how people sign up: invite, open or closed. Invite means
only people with a code from `./users.sh invite`; open lets anyone who knows
the address create an account (and use the AI key, if one is set); closed
means only accounts added with `./users.sh add EMAIL`. Ask the person. The
default is open for the quick try and invite for every other choice.

**Quick try:**

```bash
./setup.sh --quick-tunnel
./start.sh
```

**Tailscale Funnel (fixed public address):** first have the person install
Tailscale on this computer and sign in (on Linux `sudo tailscale up`). In the
Tailscale admin console, under DNS, they turn on MagicDNS and HTTPS
Certificates. Then:

```bash
./setup.sh --tailscale-funnel
tailscale funnel --bg 8000      # Linux: sudo tailscale funnel --bg 8000
./start.sh
```

The first `tailscale funnel` prints a link where the person allows Funnel for
this computer; wait for them, then run it again.

**Private Tailscale:** the same, with `./setup.sh --tailscale` and
`tailscale serve --bg 8000` instead. Every phone also needs the Tailscale app,
signed in to the same account.

**Own domain, ports open:** have the person add a DNS record at their
registrar: an `A` record for the name they want (for example
`fit.example.com`) pointing at their public IP address (find it with
`curl -4 https://ifconfig.me`), and forward ports 80 and 443 on their router
to this machine. Wait until `nslookup <domain>` shows that IP. Then:

```bash
SAKER_DOMAIN=<domain> ./setup.sh
./start.sh
```

The HTTPS certificate is fetched and renewed automatically. If `start.sh`
ends with `WARNING: https://<domain> did not answer from this computer`, open
the address it names on a phone with Wi-Fi off. If that fails too, the usual
cause is that ports 80/443 don't reach this machine (router forwarding, a
firewall, or an internet provider that blocks them); then switch to the
Cloudflare Tunnel way.

**Own domain, no open ports (Cloudflare Tunnel):** the domain's DNS must be on
Cloudflare. Have the person, in the Cloudflare dashboard, open **Tunnels**
(in the main dashboard, or under Zero Trust > Networks), create a tunnel (type Cloudflared), choose **Docker**
and copy the token (the long string after `--token`; it starts with `eyJ`).
For the tunnel they add a public hostname (Cloudflare also calls it a
published application route): their domain (for example
`fit.example.com`) with service type `HTTP` and URL `caddy:8000`. They don't
need to run the command Cloudflare shows: the kit runs the tunnel. Then:

```bash
SAKER_DOMAIN=<domain> ./setup.sh --cloudflare-tunnel   # paste the token when asked
./start.sh
```

The token is a secret: let the person paste it into the prompt themselves,
and don't repeat it back.

**Any other HTTPS proxy** the person already runs: point it at
`http://127.0.0.1:8000` and use `./setup.sh --behind-proxy`.

The first `./start.sh` downloads a few GB and builds two images. It can take
10 to 20 minutes. It ends with:

```
Saker Community Server <version> is running.
In the Saker app choose "Use my own server" and enter: <address>
```

A `WARNING` between those lines means the server runs, but its public address
did not answer from this computer. Do what it says before you connect a phone.

## 5. Check it works

Open `https://<address>/.well-known/saker` in a browser or with curl. It
answers with JSON that names the server. If it doesn't, see "When something
goes wrong" below.

## 6. Connect the phone

Tell the person, with the real address filled in:

1. Install Saker on the phone (App Store or Google Play) and open it.
2. On the sign-in screen tap **Use my own server**.
3. Enter `<address>` and tap **Check server**.
4. Check the name shown, tap **Use this server**, then close Saker and open it
   again.
5. Tap **Sign Up** and create an account. It exists only on this server.
   If sign-ups are by invite, first run `./users.sh invite`: it prints a code,
   a link and (if `qrencode` is installed) a QR code. The person enters the
   code under Sign Up, or scans the QR code in step 3 with **Scan the
   server's QR code**, which fills in the address and the code.
   If sign-ups are closed, first run `./users.sh add <their email>` instead.
   It prints a temporary password, shown once: tell it to the person, who
   signs in with it and changes it under **Settings > Account**.

To go back to Saker Cloud later: on the sign-in screen tap **Server: ... ·
Change**, then **Switch back to Saker Cloud**.

## 7. Afterwards

- If the server will be kept: run `./backup.sh --schedule` (Linux and macOS;
  on Windows run `./backup.sh` now and then). Offer encrypted off-site copies
  (README, "Off-site copies, encrypted"): a folder on another disk or cloud
  storage set up with `./backup.sh --offsite-setup` (the person signs in to
  their storage account themselves). The person types
  `SAKER_BACKUP_PASSPHRASE` into `.env` themselves and keeps it in their
  password manager; never ask for it or repeat it. Offer a failure alert
  (`SAKER_BACKUP_ALERT_URL`, for example an ntfy.sh topic) and test it with
  `./backup.sh --test-alert`.
- Reports: people can report posts; they wait for the person running the
  server. With the website on, `./users.sh admin <their email>` makes them an
  admin, and they handle reports at `https://<address>/ops` (it asks them to
  turn on two-step sign-in first). `./start.sh` prints how many are open.
- If sign-ups are open, once their own accounts exist offer to stop strangers
  signing up: set `SAKER_INVITE_ONLY="true"` (invite codes) or
  `SAKER_DISABLE_SIGNUP="true"` (closed) in `.env`, then `./start.sh`.
- Accounts: `./users.sh list`, `./users.sh add EMAIL`, `./users.sh reset EMAIL`
  (a new temporary password, for a forgotten one when the server sends no
  email), `./users.sh suspend EMAIL` and `./users.sh unsuspend EMAIL`. Show a
  temporary password only to the person running the server. Invites:
  `./users.sh invite [--uses N] [--days N] [NOTE]`, `./users.sh invites`,
  `./users.sh uninvite CODE`.
- Quick try: after the computer restarts, run `./start.sh` again. It prints
  the new address; each phone enters it under **Server: ... · Change** and
  signs in again.
- Verified foods: offer `./foods.sh`, which downloads the public-domain USDA food
  list (about 22 MB) and turns on verified foods in food search. Ask before running it.
- Updates: `./update.sh` (it backs up first). Never run the `restore.sh` of version
  0.10.x, even if a failed update prints it; see "If you ever restored a backup"
  in the full manual.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| `Cannot connect to the Docker daemon` / `docker: command not found` | Start Docker Desktop (or `sudo systemctl start docker`) and wait until it says it is running |
| `This server is already set up (.env exists)` | It is set up. Run `./start.sh`. Do not delete `.env` |
| Cloudflare Tunnel: Cloudflare shows error 1033 or 502 | Run `docker compose logs --tail 30 cloudflare-tunnel`. Check the token, and that the public hostname's service is `HTTP` `caddy:8000` |
| `The quick tunnel did not get an address` | The computer can't reach Cloudflare. Check the internet connection, firewall or VPN, then `./start.sh` again. `docker compose logs tunnel` shows details |
| `The database setup failed` | Show the person the lines it printed. Run `./start.sh` once more; if it fails the same way, stop and report it |
| `$'\r': command not found` or `bad interpreter` | The files were checked out with Windows line endings. In the `saker-server` folder run `git config core.autocrlf false && git rm -rq --cached . && git reset --hard`, then try again |
| `container ...-auth-1 is unhealthy` on a first start, and `docker compose logs auth` says `password authentication failed` | Docker still holds the data of an earlier server with the same name, and this server's new keys can't open it. Don't delete that data. In `.env` change `COMPOSE_PROJECT_NAME` to a name that is not in use (check with `docker volume ls`), then `./start.sh` |
| `restore.sh` says the backup's server is on this computer too | It protects the running server. Restore in the folder it names, or practise on another computer |
| `WARNING: https://... did not answer from this computer` | Follow the checks it prints. Only a phone outside the home network shows for certain whether the address works |
| `port is already allocated` / address already in use | Another program uses that port. Quick try and Tailscale use 8000, 8080 and 8443 on 127.0.0.1; set other free ports in `.env` with `SAKER_LOCAL_BIND`, `SAKER_HTTP_BIND` and `SAKER_HTTPS_BIND` (for example `"127.0.0.1:8010"`, `"127.0.0.1:8090"`, `"127.0.0.1:8453"`), then `./start.sh`. For Tailscale, point `tailscale serve`/`funnel` at the new `SAKER_LOCAL_BIND` port. Your own domain needs 80 and 443 free |
| `The server did not answer in time` | Run `docker compose ps` and `docker compose logs --tail 50 <service>` for any service that is not running, and report what they say |
| The app says it can't reach the server | Check step 5 from the phone's browser. For private Tailscale, the phone must have Tailscale on |
