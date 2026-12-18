# Deploying Roost HQ (Ubuntu VM + Cloudflare Tunnel)

This is a step-by-step guide to run Roost HQ on an Ubuntu VM (e.g. on Proxmox) and
reach it from anywhere - phones, other locations - with HTTPS and **no open router
ports**. It's written to be copy-paste simple. Everything runs in Docker and comes
back automatically after a reboot.

```
phone / browser
      │  https://roost.yourdomain.com
      ▼
 Cloudflare edge (TLS)
      │  encrypted tunnel (no open ports)
      ▼
 cloudflared ─▶ Caddy ──/api/*──▶ server (NestJS)
                       └──/*──────▶ web (frontend)
                          server ──▶ MySQL
```

## What you need first

- An Ubuntu VM (22.04 or 24.04), 2 vCPU / 4 GB RAM / 20 GB disk is plenty.
- A domain added to a free Cloudflare account.
- A Google account (for the Calendar API) - see step 4.

---

## Step 1 - Install the required packages

SSH into the VM and install Docker + git in one go (this script works on any Ubuntu
version and installs Docker Engine plus the `docker compose` plugin):

```bash
sudo apt update
curl -fsSL https://get.docker.com | sudo sh
sudo apt install -y git
```

Let your user run Docker without `sudo`, then apply it (log out/in, or run `newgrp`):

```bash
sudo usermod -aG docker $USER
newgrp docker
```

Make sure Docker itself starts on boot (usually already enabled):

```bash
sudo systemctl enable --now docker
```

Verify:

```bash
docker --version
docker compose version
```

## Step 2 - Get the code

Put the project in `/opt/roost-hq` (a standard place for self-hosted services). Using
`/opt` keeps it out of a personal home folder and works well with the auto-start unit
below.

```bash
sudo mkdir -p /opt/roost-hq
sudo chown $USER:$USER /opt/roost-hq
git clone https://github.com/roosthq/<your-repo>.git /opt/roost-hq
cd /opt/roost-hq
```

(If you'd rather keep it in your home folder, `git clone ... ~/roost-hq` also works -
just use that path everywhere below, including in the systemd unit.)

## Step 3 - Configure `.env`

```bash
node scripts/gen-secrets.js
```

That creates `.env` from `.env.example` and fills in every secret (session key,
token-encryption key, both database passwords, the updater secret) with fresh random
values. It never overwrites a value that is already set, so it is safe to run again.
(No Node on the host? Run `cp .env.example .env` and generate the secrets yourself with
`openssl rand -hex 32`.) **The server refuses to start while `SESSION_SECRET` or
`TOKEN_ENCRYPTION_KEY` still hold the `change-me` placeholders.**

Then edit `.env` (`nano .env`) and set:

```
NODE_ENV=production
MYSQL_ROOT_PASSWORD=<pick a strong password>
MYSQL_PASSWORD=<pick a strong password>
DATABASE_URL="mysql://roosthq:<same MYSQL_PASSWORD>@db:3306/roosthq"
SESSION_SECRET=<filled in by gen-secrets.js>
TOKEN_ENCRYPTION_KEY=<filled in by gen-secrets.js>
WEB_URL=https://roost.yourdomain.com
GOOGLE_CLIENT_ID=<from step 4>
GOOGLE_CLIENT_SECRET=<from step 4>
GOOGLE_CALLBACK_URL=https://roost.yourdomain.com/api/auth/google/callback
VITE_API_BASE_URL=/api
CLOUDFLARE_TUNNEL_TOKEN=<from step 5>
```

### SMTP (optional - invite emails)

Without these, invites still work as copy-a-link-yourself; adding them lets the server
email an invite directly. A plain Gmail account works fine as the relay:

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=<that gmail address>
SMTP_PASSWORD=<a Gmail App Password - gmail.com/apppasswords, not your login password>
SMTP_FROM="Roost HQ <same gmail address as SMTP_USER>"
```

**`SMTP_FROM`'s address must be the same address as `SMTP_USER`** (or a verified
"Send as" alias on that account) - not an arbitrary custom domain. Gmail's SMTP relay
will happily accept and send a message claiming `From: noreply@yourdomain.com` even
though it's authenticating as `you@gmail.com` (the send itself succeeds, no error
anywhere), but the *receiving* mail server checks whether `yourdomain.com`'s own SPF/
DKIM records authorize Gmail's servers to send on its behalf - they don't, by default -
so the message quietly fails that check and gets dropped or spam-filtered with no
bounce, no log, nothing. This is exactly why an invite email can report success (in
the UI, and in `docker compose logs server`) and just never arrive: the app did
everything right, Gmail accepted and relayed it, and the recipient's own spam filter
silently ate it afterward. Confirm this instance's actual `SMTP_FROM` matches its
`SMTP_USER` domain with `docker compose exec server env | grep SMTP_FROM` if invite
emails ever go missing again.

### Resend (optional - alternative to SMTP)

[Resend](https://resend.com) sends over an HTTPS API instead of SMTP, and since you
authenticate your own domain with it there's none of the `SMTP_FROM`/`SMTP_USER` mismatch
above. In Resend: add your domain (Domains), add the DNS records it shows (SPF/DKIM) and
wait for **Verified**, then create an API key (API Keys, "Sending access" is enough).

```
RESEND_API_KEY=re_...
RESEND_FROM="Roost HQ <notifications@yourdomain.com>"
```

`RESEND_FROM` must be on the verified domain (or leave both unset-from and use Resend's
`onboarding@resend.dev` sandbox, which only delivers to your own Resend account email).
If `RESEND_API_KEY` is set it takes priority and the `SMTP_*` values are ignored; remove it
to fall back to SMTP. Apply with `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d server`,
then check `docker compose logs server | grep -i "email\|resend"`. A rejected send logs
`resend send failed: <status> <reason>` (usually an unverified From domain).

## Step 4 - Google OAuth (one-time)

1. [Google Cloud Console](https://console.cloud.google.com/) → new project "Roost HQ".
2. **APIs & Services → Library** → enable **Google Calendar API**.
3. **OAuth consent screen** → External → **Testing**. Add every family member's Google
   address under **Test users** (Testing mode allows up to 100 users with no app
   verification - perfect for one family).
4. **Credentials → Create OAuth client ID → Web application.** Add Authorized redirect
   URIs:
   - `https://roost.yourdomain.com/api/auth/google/callback`
   - `http://localhost:3000/api/auth/google/callback` (for local testing)
5. Copy the Client ID + Secret into `.env`.

## Step 5 - Cloudflare Tunnel

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel →
   Cloudflared**. Name it `roost`.
2. Cloudflare asks you to choose an operating system / environment (Windows, Mac,
   Debian, Red Hat, **Docker**). Pick **Docker**. It shows a `docker run ...` command -
   **you do NOT run it.** You only need the token inside it: copy the long string that
   comes after `--token` (starts with `eyJ...`) and paste it into `.env`:
   ```
   CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoi...<long string>...
   ```
   Our `docker-compose.prod.yml` already runs the connector with this token, so running
   Cloudflare's command yourself would just start a duplicate - skip it.
3. On the tunnel's **Public Hostname** tab, add:
   - Subdomain `roost`, your domain → `roost.yourdomain.com`
   - Service: **HTTP** → `caddy:80`

## Step 6 - Launch

```bash
cd /opt/roost-hq
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

The database tables are created automatically the first time the server starts (and any
new schema changes are applied on later starts). Nothing to run by hand.

**First-time setup code.** A brand-new instance has no owner yet, so the first account is
protected by a one-time code. Find it in the server log:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs server | grep "SETUP CODE"
```

Open `https://roost.yourdomain.com`, type that code into the **First-time setup** box,
then create the owner account (with Google, or a username/email and password). After the
owner exists the code stops working. You can pin your own code with `SETUP_CODE=` in `.env`.
Family members can now reach it from their phones anywhere.

**Phones:** open the site and use *Add to Home Screen* (iPhone: Share, then Add to Home
Screen; Android Chrome offers *Install app*). On iPhone, push notifications only work
once it is added to the Home Screen.

## Step 7 - Auto-start on reboot

**The easy way (already done):** every container uses `restart: unless-stopped`, and
Docker itself is enabled on boot (step 1). So after any reboot or power loss, Docker
starts and brings the whole stack back up automatically. Nothing else required.

**Optional belt-and-suspenders (systemd):** if you want the VM to explicitly run
`docker compose up` at boot (handy if you ever `docker compose down` manually and want
it restored on reboot), install the included unit:

```bash
sudo cp /opt/roost-hq/deploy/roost-hq.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now roost-hq
```

Check it: `sudo systemctl status roost-hq`. (If you cloned somewhere other than
`/opt/roost-hq`, edit the `WorkingDirectory` in the unit first.)

## Step 8 - Kiosk (Raspberry Pi)

In the app (as owner): **Display access → Generate kiosk link**. You get
`https://roost.yourdomain.com/?display=1&token=...`. Point the Pi's browser at it - no
login, works over the internet.

## Step 9 - App updates from inside the app (optional)

Once this is set up, the owner account can check for and install updates from
**Settings → Instance → App updates** instead of SSHing in every time (the manual
`git pull` flow under **Day-to-day** below still always works too - this is optional,
not a replacement).

It's a separate, unpublished `updater` container that does the actual git/docker work
(see `PLANNING.md` #15 for the full design) - `server` only ever talks to it over the
internal Docker network, authenticated with a shared secret. Nobody outside the box
can reach it.

**Set these in `.env`:**

```bash
echo "UPDATE_SHARED_SECRET=$(openssl rand -hex 32)"
```

```bash
# Must match Step 2's clone path exactly:
HOST_REPO_PATH=/opt/roost-hq
# Absolute path to this VM user's own .ssh dir (already has whatever key
# makes plain `git pull` work today - the updater container reuses it
# rather than needing separate credentials of its own):
HOST_SSH_DIR=/home/YOUR_USER/.ssh
```

Find your actual `$HOME` first if unsure: `echo $HOME`.

**Then bring the new service up:**

```bash
cd /opt/roost-hq
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build updater server
```

That's it - **Settings → Instance → App updates** now works. Before every install the
updater writes a database snapshot to `backups/pre-update_<time>.sql.gz` (newest 5 are
kept), and only reports success once the server is healthy again. Database changes only
ever move forward, so **if an update goes wrong, restore the snapshot** (see *Restoring
a backup* below) rather than just rolling the code back. Two channels:

| Channel | Source | Notes |
|---|---|---|
| Stable releases | Newest GitHub tag | Recommended - tested, versioned. |
| Main branch | Tip of `main` | Gets fixes sooner, less tested. |

Auto-check (daily, records what it finds) and auto-install (unattended, restarts the
whole app for the whole family - off by default even if auto-check is on) are both
under the same panel. There's one level of rollback: installing captures the commit
you were on first, so "Roll back to previous version" undoes exactly the most recent
install.

**If you're running your own fork**, point `UPDATE_REPO_URL` (and `UPDATE_BRANCH` if
not `main`) at it in `.env` - never editable from inside the app itself, on purpose
(see PLANNING.md #15 for why).

**Creating a release tag** (for the Stable channel to have something to find):

```bash
git tag v1.2.3
git push origin v1.2.3
```

Or use GitHub's UI: Releases → Draft a new release.

---

## Day-to-day

**Update to the latest code:**

```bash
cd /opt/roost-hq
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Database migrations are applied automatically when the server starts, so there is no
separate schema step.

> If a pull **changed dependencies** (`package.json`), add `--renew-anon-volumes` to
> the `up` command so the container's `node_modules` volume is refreshed - otherwise
> Docker keeps the stale volume and new packages appear missing.

**View logs:** `docker compose logs -f`

**Back up the database:**

A nightly dump is already written to `./backups` by the `backup` container (kept for
`BACKUP_RETENTION_DAYS`, default 14). For an extra manual copy:

```bash
docker compose exec db mysqldump -u root -p roosthq > ~/roosthq-backup-$(date +%F).sql
```

Copy the `backups/` folder somewhere off this machine now and then. A backup that lives
only on the same disk does not survive that disk.

**Restoring a backup** (do this once as a drill before you need it):

```bash
cd /opt/roost-hq
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop server
gunzip -c backups/roosthq_YYYYMMDD_HHMMSS.sql.gz |   docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T db   sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"'
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d server
```

Restoring replaces the current data with the backup's. The server re-applies any newer
migrations on start.

**Screensaver photos are not in the database dump.** The photo list (albums, sizes,
dates) is in MySQL and so in the nightly dump, but the image files live in the
`screensaver_data` Docker volume. They survive rebuilds and updates, but not a lost disk.
If the photos matter to you, copy them out now and then:

```bash
docker run --rm -v roost-hq_screensaver_data:/data -v "$PWD":/out alpine tar czf /out/screensaver-photos.tgz -C /data .
```

(The volume is named `<project>_screensaver_data`; check `docker volume ls` if yours differs.)
A restored database whose photo files are missing just shows those photos as gaps - nothing breaks.

**Photos from a folder.** The server can copy pictures from a folder on the VM into a
screensaver album. The prod compose file mounts `./screensaver-import` (next to
`docker-compose.yml`, or the path in `SCREENSAVER_IMPORT_PATH` in `.env`) read-only at
`/import`. Put pictures in it, or in sub-folders of it, from a NAS share, Syncthing,
Nextcloud, or just `scp`. Then in Settings, Displays, "Screensaver photos", add a source
of type "Folder" and pick the folder. It checks every 30 minutes; "Sync now" does it at
once. Pictures are resized to 1920 pixels on the way in; your originals are never changed.
Supported: JPEG, PNG, WebP, GIF, TIFF, AVIF. (Phone HEIC files are not; export them as JPEG.)
Pictures you delete from the folder disappear from the screensaver on the next sync. The
screensaver keeps its own resized copies, so a lost folder does not lose them at once, but a
sync that finds the folder completely empty leaves them alone rather than clearing everything
(a share that is not mounted looks the same as an empty folder).

**Calendar links.** Settings, Calendars, "Follow a calendar link" copies a public iCal/ICS
link (iCloud, Outlook, a school site) into a read-only calendar and refreshes it about every
15 minutes. The server downloads the link itself, so it refuses addresses that point inside
its own network (loopback, private ranges, the cloud metadata address) as a guard against a
pasted link reaching your other services. If you serve a calendar from your own LAN
(Nextcloud, Radicale), set `ICS_ALLOW_PRIVATE=1` in `.env` and rebuild the server. The links
are stored encrypted with `TOKEN_ENCRYPTION_KEY`, so keep that key stable; if it ever changes,
re-paste the links with "Change link". The copied events are in the normal database dump.

**Reminders:**
- No router ports are opened - all traffic comes through the tunnel. Don't port-forward.
- Don't change `SESSION_SECRET` / `TOKEN_ENCRYPTION_KEY` after launch (it logs everyone
  out and invalidates stored Google tokens).
- Google sign-in is optional; only accounts you added as OAuth test users (or that were
  invited) can sign in.
- In production the database (3306) and API (3000) are only published on `127.0.0.1`
  and the web container is not published at all. Do not add `ports:` mappings back; on
  a server with a public IP, Docker-published ports bypass `ufw`.
