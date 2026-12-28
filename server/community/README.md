# Saker Community Server

Run your own Saker server and use it from the normal Saker app. Your account
and all your tracking data live on your machine instead of Saker Cloud.

Status: **beta (version in `VERSION`).** It has been run on test machines
and phones behind a tunnel. See
[What is not done](#what-is-not-done).

## Choose how phones reach it

Phones only talk to a server over HTTPS, and HTTPS needs a name, so a bare
home address such as `192.168.1.50` will not work. Pick one:

| Way | Who can reach it | What you need | Setup |
| --- | --- | --- | --- |
| **Quick tunnel (to try it)** | Anyone with the address | Nothing extra. The address changes when the tunnel or computer restarts | `./setup.sh --quick-tunnel` |
| **Tailscale Funnel (recommended to keep it, free)** | Anyone with the address | A free Tailscale account on the server; nothing on the phones | `./setup.sh --tailscale-funnel` |
| Private Tailscale | Only your own devices, at home or away | A free Tailscale account; the Tailscale app on each phone | `./setup.sh --tailscale` |
| Your own domain | Anyone with the address | A domain pointing at the machine, ports 80 and 443 open | `./setup.sh` |
| Your own domain through a Cloudflare Tunnel (no open ports) | Anyone with the address | A domain on Cloudflare (free plan) | `./setup.sh --cloudflare-tunnel` |
| Your own reverse proxy | Anyone with the address | A proxy that already serves HTTPS for your domain | `./setup.sh --behind-proxy` |

A private Tailscale server can't be reached by other servers, and a quick
tunnel's address keeps changing, so following across servers is off for
both. Tailscale Funnel, your own domain and a tunnel to your domain keep it.

An AI coding agent can do the whole set-up: point it at `AGENTS.md` in the
root of the public repository.

## What you need

- A computer with Docker: 4 GB memory free, 2 cores and 40 GB of disk or more.
  A 64-bit Raspberry Pi 4 or 5 with 8 GB and an SSD works too.
  - **Linux:** Docker Engine with the Docker Compose plugin, git and openssl.
  - **Windows:** Docker Desktop (WSL 2 engine) and Git for Windows. Run the
    scripts in **Git Bash**.
  - **macOS:** Docker Desktop. Run the scripts in Terminal.
- One of the ways above for phones to reach it.
- This repository on that machine.
- Optional: an email (SMTP) account, to confirm new accounts and reset passwords
  with a 6-digit code.
- Optional: an Anthropic API key, for AI.

## Install

```bash
cd server/community
./setup.sh     # asks for your domain and a few settings, writes .env
./start.sh     # starts everything and waits until it answers
```

`start.sh` gets the HTTPS certificate by itself and renews it. The first start
takes a few minutes: it downloads the parts, builds the Saker API and sets up
the database. At the end it opens the server's public address once and warns
you when that does not answer, with what to check.

The normal Saker app from the App Store or Google Play has the server option
(from version 1.0.6 build 95). Saker Cloud stays its default.

Then, in the Saker app, on the sign-in screen:

1. Tap **Use my own server**.
2. Enter your domain, for example `fit.example.com`, and tap **Check server**.
3. Check the name and address shown, then tap **Use this server**.
4. Close Saker and open it again.
5. Tap **Sign Up** and create your account. It exists only on your server.
   If sign-ups are by invite (the default), first run `./users.sh invite` and
   enter the code it prints; or scan its QR code under **Use my own server**
   (**Scan the server's QR code**), which fills in the address and the code.

To go back, tap **Server: … · Change** on the sign-in screen and choose
**Switch back to Saker Cloud**.

## AI with your own key

Answer the AI question in `setup.sh`, or later set these in `.env` and run
`./start.sh`:

```
SAKER_OPERATOR_AI_ENABLED="true"
ANTHROPIC_API_KEY="sk-ant-..."
SAKER_AI_DAILY_BUDGET_USD="5"
```

Everyone with an account on your server then gets Saker's built-in AI with no
subscription. The key stays on the server. The app never sees it. You pay
Anthropic for the usage.

`SAKER_AI_DAILY_BUDGET_USD` stops AI for the day once the server has spent
that much. The count is kept in memory and starts again when the server
restarts, so also set a spend limit in your Anthropic account.

## AI with your own model (Ollama)

The built-in AI can use a model you run yourself, so nothing goes to an AI
company and there is no bill. Any server that answers Anthropic's Messages
API works; [Ollama](https://ollama.com) 0.14 or newer does.

1. Install Ollama and download a model that supports tools, for example
   `ollama pull qwen3:14b`. Meal photos also need a model that can see
   pictures, such as one of the `qwen3-vl` models.
2. Give it room. Ollama's normal context is too short for the assistant, so
   set `OLLAMA_CONTEXT_LENGTH=32768` (or more) for the Ollama service.
3. Ollama asks for no password, so it must never be reachable from the
   internet. On Linux, let only this server reach it: set
   `OLLAMA_HOST=172.17.0.1` (Docker's address on this computer) rather than
   `0.0.0.0`. When Ollama runs on another computer at home, set `OLLAMA_HOST`
   to that computer's home address (such as `192.168.1.20`) and keep port 11434
   closed on the router. On a rented server (VPS) that has a public address,
   never use `0.0.0.0`: anyone could use your graphics card and read what is
   sent to it. Check from another network that port 11434 does not answer.
4. Set these in `.env` and run `./start.sh`:

```
SAKER_OPERATOR_AI_ENABLED="true"
SAKER_LOCAL_AI_URL="http://host.docker.internal:11434"
SAKER_LOCAL_AI_MODEL="qwen3:14b"
```

`host.docker.internal` is the computer this server runs on. For another
computer use its address, such as `http://192.168.1.20:11434`. If your model
server needs a key, add `SAKER_LOCAL_AI_KEY`. While `SAKER_LOCAL_AI_URL` is
set, the Anthropic key and the daily budget are not used.

Everyone on the server shares that one model, and a small one makes more
mistakes than Claude. Plan for a graphics card with at least 16 GB of memory.

One person can also use a model at home without any of this, on Saker Cloud
too: in the app, **Settings → AI assistant → My API key → Home AI**.

## Saker Pro without operator AI

If you set up neither an Anthropic key nor your own model, people on your server can still buy
Saker Pro in the app, with no Saker Cloud account. The phone keeps a random
store id for the account, the purchase is checked by Saker Cloud with the
store, and the built-in AI then runs on Saker Cloud for that id. Saker Cloud
learns only that id, never the account's name, email or data, except what the
person sends in AI chats. With your own key set, everyone already has the AI
and nothing is sold.

## The website

Your server can also serve the saker.fit website at its own address, so people
sign in on the web with their app account. Put a copy of the Saker website
repository on the server and answer the website question in `setup.sh`, or
set this in `.env` and run `./start.sh`:

```
SAKER_WEBSITE_DIR="/path/to/saker_website"
```

It has the logged-in product (dashboard, Builder, calendar, activities,
strength, body, trends, performance, progression, imports and export,
settings and the assistant), sign-in and account deletion. Saker Cloud's
marketing, Saker Pro sales, admin area, Arena and Connect AI are left out, and
its policy pages are replaced by an "About this server" page with your name,
privacy notice and contact. Details: `deploy/self-hosted/README.md` in the
website repository. The first build takes a few minutes.

## Everyday tasks

| Task | Command |
| --- | --- |
| Update to the newest release | `./update.sh` (backs up first) |
| Back up now | `./backup.sh` |
| Back up every night | `./backup.sh --schedule` |
| Restore a backup | `./restore.sh backups/saker-<time>` |
| Load the verified USDA food list | `./foods.sh` (once; run again to refresh) |
| See this server's version | `cat VERSION` |
| See what is running | `docker compose ps` |
| Read the logs | `docker compose logs --tail 100` |
| Stop | `docker compose stop` |
| Stop or allow new sign-ups | set `SAKER_DISABLE_SIGNUP="true"` (or `"false"`) in `.env`, then `./start.sh` |
| List accounts | `./users.sh list` |
| Add an account | `./users.sh add EMAIL` (prints a temporary password, shown once) |
| Forgotten password | `./users.sh reset EMAIL` (a new temporary password) |
| Suspend or restore an account | `./users.sh suspend EMAIL`, `./users.sh unsuspend EMAIL` |
| Invite someone | `./users.sh invite` (a code, a link and a QR code; see below) |
| Make someone an admin of the website | `./users.sh admin EMAIL` (`./users.sh unadmin EMAIL` undoes it) |

`setup.sh` asks how people sign up:

- **invite** (the default, except for the quick try): anyone with an invite
  code from you. `./users.sh invite` makes a code for one person, valid for 7
  days, and prints a link (`https://saker.fit/join/<your address>/<code>`)
  and, when `qrencode` is installed, a QR code. Send the link, or let them scan
  the QR code with **Scan the server's QR code** under **Use my own server**:
  the app fills in your address and the code. Options: `--uses N` for a code
  several people can use, `--days N`, and a note for yourself, for example
  `./users.sh invite --uses 5 --days 30 family`. `./users.sh invites` lists
  the codes still open, `./users.sh uninvite CODE` withdraws one.
- **open**: anyone who knows the address, who then also uses your AI key if
  you set one.
- **closed**: only accounts you add with `./users.sh add`.

To change it later, set `SAKER_INVITE_ONLY` and `SAKER_DISABLE_SIGNUP` in
`.env` (invite: `"true"` and `"false"`; open: both `"false"`; closed:
`SAKER_DISABLE_SIGNUP="true"`), then `./start.sh`. People change a temporary
password in the app under **Settings > Account**. Password sign-ins, sign-ups and codes are
limited per visitor address (sign-ins: 60 per 5 minutes after a burst of 30;
change it with `SAKER_SIGNIN_RATE_LIMIT` in `.env`). Behind a tunnel,
Tailscale or your own proxy, the visitor's address comes from
`X-Forwarded-For`, so your proxy must add it. With IPv6, one home or server
(a /64 network) counts as one visitor.

A second copy of the kit on the same computer, in another folder, gets its
own Docker project name (`COMPOSE_PROJECT_NAME` in `.env`), data and local
ports from `setup.sh`, so the two never mix. The same happens when Docker still
holds the data of an earlier server whose folder is gone: that data stays as it
is, and the new server starts empty under another name.

Never delete `.env` or change the values under "Secrets and identity" in it.
They are this server's keys. New ones lock every account out.

## Home Assistant and your own tools

Each person can make personal access keys in the app under **Settings →
Personal access keys**. A key reads a short daily summary of that person's own
account and nothing else. `HOME_ASSISTANT.md` at the top of the public
repository explains the Home Assistant integration. To switch keys off for the
whole server, set `SAKER_PERSONAL_KEYS_ENABLED="false"` in `.env` and run
`./start.sh`.

## Moving an account to or from this server

Anyone can take their account with them: from Saker Cloud to this server, back
again, or between two servers.

1. In the app, signed in to the old account: **Settings → Data → Move to
   another server**. Enter the new server's address, or choose Saker Cloud.
2. Close Saker and open it again. Create an account on the new server, or sign
   in to one.
3. Saker offers to bring everything in. It can also be found under **Settings →
   Data → Bring in your old account**.

The phone copies the account, photos included; the two servers never talk to
each other, so it also works with a server that only your own network can reach.
If it stops halfway, start it again: nothing arrives twice. A few years of
training and food take a few minutes.

What stays behind: anything that came from Garmin (Garmin does not allow
passing it on), followers, likes, comments, clubs and challenges. XP, badges and
records are worked out again from the workouts. The old account stays on its
server until its owner deletes it.

Both servers need this version or newer.

## Backups

`./backup.sh` saves everything into one folder, `backups/saker-<time>/`: the
database, its roles, every uploaded picture, this server's `.env` and the kit
version, with checksums. `./backup.sh --schedule` adds a nightly backup at
03:15 (through cron; if you turned it on with 0.10.2 or older on a Mac, run it
again so that it finds Docker). Only the newest 14 are kept; set `SAKER_BACKUP_KEEP` in
`.env` to change that.

A backup holds everyone's data and this server's keys. A backup that stays on
the same disk does not survive that disk failing, so let the kit copy each one
somewhere else, encrypted.

### Off-site copies, encrypted

Add these to `.env`:

```
SAKER_BACKUP_OFFSITE="/mnt/nas/saker"
SAKER_BACKUP_PASSPHRASE="a long passphrase only you know"
```

`SAKER_BACKUP_OFFSITE` is a folder on another disk (a NAS, a USB disk) or a
cloud storage place. For cloud storage run `./backup.sh --offsite-setup` once:
it opens rclone's setup (in Docker, nothing to install), where you add your
account (Backblaze B2, Amazon S3, Google Drive, Dropbox, OneDrive, SFTP and
many more) under a name of your choice. Then write it as name:folder, for
example `SAKER_BACKUP_OFFSITE="b2:my-bucket/saker"`. The account's settings
stay in the `rclone` folder next to `.env`.

After every backup the kit packs it into one file, encrypts it with the
passphrase (AES-256, the key made from the passphrase with 600,000 rounds of
PBKDF2), copies it there, checks the copy and keeps the newest 30
(`SAKER_BACKUP_OFFSITE_KEEP`). The cloud storage only ever sees encrypted
files. Keep the passphrase in your password manager as well: without it no
copy can be opened, by you or anyone else. It needs at least 12 characters.

### Hearing when a backup fails

```
SAKER_BACKUP_ALERT_URL="https://ntfy.sh/<a topic only you know>"
SAKER_BACKUP_PING_URL="https://hc-ping.com/<your check's id>"
```

`SAKER_BACKUP_ALERT_URL` gets a message whenever a backup or its off-site
copy fails; with ntfy.sh you see it on your phone in the ntfy app.
`SAKER_BACKUP_PING_URL` is a healthchecks.io check (free): the kit pings it
after each good backup and at `/fail` after a bad one, so you are also told
when backups stop running at all, for example after the computer was off.
`./backup.sh --test-alert` sends a test.

## Restoring

```bash
./restore.sh backups/saker-20261209-031500
```

From an off-site copy: get the `saker-<time>.tar.enc` file back onto the
machine, run `./backup.sh --decrypt saker-<time>.tar.enc` (it asks for the
passphrase when `.env` doesn't have it), then `./restore.sh` the folder it
names.

This replaces everything on the server with the backup. It first saves the
server as it is now (starting the database for that if it is stopped; it stops
without changing anything if that fails), checks the backup's checksums, refuses a backup made by a
newer version of the kit, and refuses one made with different keys. To move to
a new machine, copy the repository and the backup there and run
`./restore.sh --use-backup-env backups/saker-...`, which also takes the old
server's `.env`, then point the address at the new machine.

To practise a restore, use another computer. On the computer that runs the
server, `restore.sh` in a second folder refuses, because the backup carries the
server's own Docker name and would replace the running one.

In a script, where nobody can type `yes`, set `SAKER_RESTORE_CONFIRM=yes`.
Only if the database cannot start at all and you are sure, add
`SAKER_RESTORE_SKIP_SAFETY_BACKUP=yes` to restore without that first backup.

### If you ever restored a backup

**Did you ever run `./restore.sh` with version 0.10.2 or older? Then run
`./update.sh` now.** The old `restore.sh` left the database more open than it
should be: people without an account could reach parts of it that are meant to
be closed. Restoring was the only cause; a server that never restored a backup
is not affected.

Version 0.11.0 and newer check this on every start and close it by themselves.
`./start.sh` says so when it had something to close. You don't need to set up a
new server, and your accounts and data stay as they are. Until you can update,
stop the server with `docker compose stop`.

- Backups made on such a server are safe to restore with 0.11.0 or newer.
  Don't restore any backup with an older version's `restore.sh`, even if a
  failed update suggests it.
- The server keeps no record of who used the opening. If something in an
  account is missing or looks wrong, restore a backup from before that.

## Admin pages and reports

When someone reports a post or a comment in the app, the report waits for you.
`./start.sh` says how many are open. With the website on, make your own
account an admin once:

```bash
./users.sh admin you@example.com
```

Then sign in on your server's website and open `/ops`. The first visit asks you
to turn on two-step sign-in (an authenticator app). You get the reports from
your own people and from other servers, the word filter, accounts (suspend,
restore), the other servers yours talks to, and a log of what admins did.
Saker Cloud's own pages (foods, challenges, races, Arena and so on) are left
out. Without the website, act on a report with `./users.sh suspend`.

## Ready-made images (PCs and Raspberry Pi)

`./start.sh` first tries to download the two Saker images for this version
(`ghcr.io/saker-fit/saker-community-api` and `saker-community-storage`), made
for both ordinary PCs (amd64) and 64-bit ARM computers such as a Raspberry Pi
4 or 5 with 8 GB. That skips the slow build. When they are not available it
builds them on the machine as before. Set `SAKER_IMAGES="build"` in `.env` to
always build, or `SAKER_IMAGES="prebuilt"` to refuse building. The website,
when turned on, is always built on the machine because it carries your
server's address.

On a Raspberry Pi use a 64-bit OS (Raspberry Pi OS 64-bit or Ubuntu), 8 GB of
memory and an SSD rather than an SD card; the database writes a lot.

Someone running their own copy of this repository can publish the images
with the `Release images` workflow in `.github/workflows/`: it runs on a
`community-server-v*` tag and pushes to the repository owner's GitHub
packages; make the two packages public once, then set
`SAKER_IMAGE_REGISTRY="ghcr.io/<owner>"`.

## Versions and updates

The kit's version is in `VERSION`. Releases are the git tags
`community-server-v<version>`. `./update.sh` backs up, switches to the newest
release and runs `./start.sh`, which applies new database changes once each;
`./update.sh 0.9.1` picks a release. Going back to an older release is
refused. If an update does not start, your data is kept: fix what it shows and
run `./start.sh` again. It also prints the command that returns to the
previous version and its backup. That command uses the newer version's
`restore.sh` on purpose.

## Push notifications

People on your server can turn on push notifications for comments, likes and
follows in the app (**Settings > Push notifications**). It works without any
setup:

- **iPhone and Android from Google Play** get pushes through the Saker push
  gateway on Saker Cloud, because only Saker can send to Saker's signed app.
  Your server stores a sealed handle instead of the phone's push token, and
  each push it asks for carries no content: the phone shows "New activity on
  your Saker server", and the app loads the rest from your server. To
  deliver it, Saker Cloud opens the handle and sees the phone's push token,
  your server's address, the time and how many notifications there were;
  never the account, the person or what happened.
- Android builds installed outside Google Play have no push.

To stop using the Saker push gateway, set an empty value in `.env` and run
`./start.sh`; iPhones and Play-build phones then get no pushes:

```
SAKER_PUSH_GATEWAY_URL=""
```

The database sets up its own wake-up secret on start (`community.sql`).
Pushes that cannot go out are dropped after an hour and cleaned up after
seven days.

## What works and what differs from Saker Cloud

- **Expected to work the same** (it is the same database and app code as
  Saker Cloud, but it has not been checked screen by screen yet): accounts, workouts, routines, the exercise library,
  planner, nutrition and food logging (including restaurant chain items),
  weight, water, fasting, recovery, health imports, photos, profiles (with
  "PRs (12 mo)" and Compare badges), monthly challenges, clubs, Year in
  Review, share images, and the social feed between people on your server.
- **Splits, graphs, best efforts and route maps** work for runs and rides
  recorded with the phone's GPS and for workouts with a route from Apple
  Health. Followers on other servers see them too (the start and end a
  person hides stay hidden). Only the ones from Garmin stay on Saker Cloud.
  Map tiles come from OpenFreeMap straight to the phone.
- **Verified foods:** food search on Saker Cloud also shows about 14,000
  verified USDA foods. Run `./foods.sh` once to load the same list here (it
  downloads about 22 MB from USDA; the data is public domain). With a free
  `FDC_API_KEY` from USDA in `.env`, barcodes of packaged foods are looked up
  there too. Open Food Facts, restaurant chain items and people's own foods
  work without it.
- **Basic AI on the phone** (Apple Intelligence or Gemini Nano, where the
  phone has it) works the same, because it never uses a server.
- **AI:** included for everyone when you set a key. Without a key, people can
  still enter their own key in the app's AI settings.
- **Race list and medals:** the public kit starts with an empty race list,
  because the race data Saker Cloud uses cannot be passed on. People can
  still add their own races to Event Passport. New medal art is not drawn
  on a self-hosted server.
- **Garmin Connect:** Saker Cloud only. Garmin's terms allow it only on
  servers that Saker runs, so the app hides it on your server. Garmin data
  from Saker Cloud is never sent to other servers either: posts that carry
  it are not shared across servers, and it is left out of club totals and
  leaderboards that other servers see. Activities that reach Apple Health
  or Health Connect (from any watch) still come in through those.
- **Weather:** the app uses Saker Cloud's weather by default. People can
  choose another source in **Settings > Weather settings**: Apple Weather,
  Open-Meteo (free, no key), OpenWeatherMap with their own key, a custom
  weather server, or none.
- **Saker Pro:** sold from the app when you have not set an AI key (see
  above).
- **Website:** optional, see "The website".
- **Push notifications:** see "Push notifications".
- **Not available:** Saker Cloud's leaderboards; Sign in with Apple (people
  sign up with an email address and a password); race-day kits (the finish-line
  codes for race organisers, which Saker Cloud approves); looking up official
  powerlifting results; connecting ChatGPT or
  Claude to an account (Connect AI), because it signs in through saker.fit
  (personal access keys and Home Assistant work instead); and the race,
  medal, challenge and food-review admin pages, which serve Saker Cloud's own
  data.
- **Links to events** open through saker.fit and then the app. They work for
  people on your server; people on other servers cannot open an event that
  lives on yours, because events are not shared between servers.
- **Separate accounts:** an account on your server is not a Saker Cloud
  account. See "Moving an account to or from this server".

## Try it on one machine first

```bash
./setup.sh --local    # serves http://127.0.0.1:8000, no domain or certificate
./start.sh
```

Only a debug build of the app can connect to this address (from the Android
emulator use `http://10.0.2.2:8000`). Release builds accept HTTPS only.

## Quick try with a Cloudflare quick tunnel

```bash
./setup.sh --quick-tunnel
./start.sh
```

`start.sh` starts a Cloudflare quick tunnel (the `tunnel` service), which
gives the server a free public HTTPS address such as
`words-words-words.trycloudflare.com`, writes it into `.env` and prints it.
Nothing is opened on your router and no account is needed. Enter that address
in the app.

Cloudflare gives a new address every time the tunnel starts: after the
computer or Docker restarts, run `./start.sh` again. It prints the new
address; on each phone tap **Server: ... · Change** on the sign-in screen,
enter it and sign in again. Accounts and data on the server are kept, and
the server moves its picture rules and profile pictures to the new address;
pictures in posts made before the change no longer show. Following across
servers is off. Cloudflare offers quick tunnels for testing
only; for a server you keep, move to Tailscale Funnel or a domain.

## Public, with Tailscale Funnel

A fixed public address on Tailscale's `ts.net` domain, with no domain to buy
and no open ports. Phones need nothing extra.

1. Install Tailscale on the server machine and sign in (`sudo tailscale up` on
   Linux; the Tailscale app on Windows and macOS).
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and
   **HTTPS Certificates**.
3. Run:

   ```bash
   ./setup.sh --tailscale-funnel
   sudo tailscale funnel --bg 8000   # without sudo on Windows and macOS
   ./start.sh
   ```

   The first `tailscale funnel` prints a link to allow Funnel for this
   machine. Open it, allow it, and run the command again.
4. In Saker, tap **Use my own server** and enter the name `setup.sh` printed.

Following across servers works, because the address is public and fixed.

## Private, with Tailscale

1. Install Tailscale on the server machine and sign in (`sudo tailscale up`).
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and
   **HTTPS Certificates**.
3. Run:

   ```bash
   ./setup.sh --tailscale        # uses this machine's name, for example saker.tail1234.ts.net
   sudo tailscale serve --bg 8000
   ./start.sh
   ```

4. Install the Tailscale app on each phone and sign in to the same account.
   In Saker, tap **Use my own server** and enter the name `setup.sh` printed.

Nothing is opened to the internet. When a phone is away from Tailscale it
keeps working with the data it has: workouts, food, the planner, weight and
the rest are saved on the phone and sent to the server once it can reach it
again. The feed, comments and AI need the server.

## Your own domain with no open ports (Cloudflare Tunnel)

For a home connection where ports 80 and 443 can't be opened. Your domain's
DNS must be on Cloudflare (the free plan is enough).

1. In the Cloudflare dashboard open **Tunnels** (in the main dashboard,
   or under Zero Trust > Networks) and create a tunnel (Cloudflared). Choose **Docker** and copy the token (the
   long string after `--token`). You don't run Cloudflare's command: the kit
   runs the tunnel.
2. Add a public hostname to the tunnel (also called a published
   application route): your domain, for example
   `fit.example.com`, with service `HTTP` and URL `caddy:8000`.
3. Run:

   ```bash
   ./setup.sh --cloudflare-tunnel   # asks for the domain and the token
   ./start.sh
   ```

The token is kept in `.env` (`SAKER_CLOUDFLARE_TUNNEL_TOKEN`) and the
`cloudflare-tunnel` service runs it. Following across servers works.

## Behind a tunnel or your own reverse proxy

If something else already serves HTTPS for your domain (a Cloudflare Tunnel,
a home reverse proxy), point it at `http://127.0.0.1:8000` and run:

```bash
./setup.sh --behind-proxy
./start.sh
```

Saker then asks for no certificate and opens no public ports. The tunnel or
proxy must be running before `./start.sh`.

## How it is put together

One Docker Compose project. Only the gateway is reachable from outside.

| Part | What it does |
| --- | --- |
| `caddy` | Gateway. HTTPS certificate, and routing to the parts below |
| `db` | PostgreSQL, with Saker's migrations from `supabase/migrations` |
| `auth` | Sign-in (Supabase Auth) |
| `rest` | Data access (PostgREST), under the database's row-level security |
| `storage` | Photos and files |
| `functions` | Account deletion, food search and push notifications |
| `api` | Saker API: tells the app about this server, and runs AI |
| `web` | The website (only with `SAKER_WEBSITE_DIR`) |
| `migrate` | Runs once per start: applies new migrations and the exercise library |

Versions are the ones pinned in `../self-host/images.lock.json`.

## Following people on other servers

Servers set up with a domain can follow each other's people. In the app a
person follows `name@other.server`; that person's posts then arrive here.

- The other server calls this one back before it believes a follow, so a
  server cannot pretend to be someone else's.
- The followed person's own privacy settings, follow approval, removal and
  blocks apply to followers from other servers exactly as to local ones.
- Posts are only ever fetched. No server can write into another.
- Tapping a post from another server opens it in full, with its comments,
  read live from that server with the follower's own permissions. Likes and
  comments on it are delivered to that server, which applies them through its
  normal rules. Pictures load from the
  other server through links that expire after one hour.
- The rules live in the migration
  `supabase/migrations/20261208100000_follow_federation.sql` and start
  switched off. This kit switches them on in `federation.sql`, which records
  your server's address and gives the Saker API its own restricted
  database sign-in.
- Servers talk to each other through the Saker API
  (`/api/v1/follow-federation/...`), never straight to the database, so no
  federation function can be run by an anonymous caller of the Data API.
- Saker Cloud uses the same migration. Its people are written as
  `name@saker.fit`. Pictures on Saker Cloud posts are not shown on other
  servers, because that would need Saker Cloud's signing secret stored in
  its database.
- People on Saker Cloud can follow people on your server too. The app
  offers it to Saker Cloud accounts while Saker Cloud's own
  `/.well-known/saker` lists `follow_federation_v1`, so it is switched on
  or off on Saker Cloud's server, not in the app.
- Only Saker servers take part. A server is followed, or believed, only
  after its `/.well-known/saker` names its own address and offers
  `follow_federation_v1`; Mastodon and other ActivityPub servers have no
  such document and are refused.

Set `SAKER_FOLLOW_FEDERATION_ENABLED=false` in `.env` to turn this off.

### Clubs across servers

People here can join clubs on other Saker servers (including Saker Cloud),
and people elsewhere can join clubs here. It works like following:

- A club stays on the server where it was made, and that server stays in
  charge of it. Someone from another server joins through their own server,
  which the club's server calls back to check before adding them. They
  appear in the club as `name@server` and follow the club's normal rules,
  moderators, blocks and reports.
- Reads and posts are passed through live by the member's own server with a
  secret token for that membership; no server can write into another's
  tables.
- Workouts never leave the member's server. If they choose to count their
  activity, only this month's totals are sent, and the club's server caps
  numbers no person could reach. Each club owner can leave totals from other
  servers out of leaderboards and the club goal (they count by default).
- People from other servers can't be moderators or owners.
- Each club owner chooses who can join: people on all Saker servers (the
  default), people here and on Saker Cloud only, or people here only.
  Narrowing it removes members who no longer fit.
- Find clubs on another server from Clubs, Discover, "Find clubs on another
  server", with the server's address and a name or invite code. Only public
  clubs that are open to your server are listed.
- The rules are in `supabase/migrations/20261213120000_club_federation.sql`.
  Servers advertise `club_federation_v1` in `/.well-known/saker`.

Set `SAKER_CLUB_FEDERATION_ENABLED=false` in `.env` to turn clubs across
servers off while keeping follows. Turning follows off turns clubs across
servers off too. Push alerts for posts in clubs on other servers are not
sent yet.

## What is not done

- A run on a public domain with a real certificate, and runs with Tailscale
  and Tailscale Funnel on a phone.
- Whoever runs the server can read everything stored on it. Only run one for
  people who are comfortable with that.
