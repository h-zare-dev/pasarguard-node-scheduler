# Production deployment: GHCR image + Compose + `.env`

GitHub Actions owns **all builds**. A production Ubuntu server only needs Docker Engine and Docker Compose v2; it does not need Git, Node.js, the project source, a Dockerfile or any build script. After each approved change to `main`, GitHub Actions tests the code, builds and publishes `ghcr.io/h-zare-dev/pasarguard-node-scheduler:main`. The operator **manually pulls** that image. There is no SSH auto-deploy, remote `git pull`, `docker build`, or systemd source updater.

## Clean installation (new server)

Keep precisely these two files under `/opt/pasarguard-node-scheduler`:

```bash
install -d -m 700 /opt/pasarguard-node-scheduler
cd /opt/pasarguard-node-scheduler
curl -fsSL https://raw.githubusercontent.com/h-zare-dev/pasarguard-node-scheduler/main/compose.yaml -o compose.yaml
nano .env
chmod 600 .env
```

`.env` needs only three bootstrap values:

```dotenv
TELEGRAM_BOT_TOKEN=YOUR_PRIVATE_TELEGRAM_BOT_TOKEN
PANEL_API_KEY=YOUR_PRIVATE_PASARGUARD_API_KEY
TELEGRAM_OWNER_ID=YOUR_NUMERIC_TELEGRAM_USER_ID
```

Do not paste populated tokens into chat, shell history, screenshots or public issues. The PasarGuard API key needs only `nodes.read` and `nodes.update`. Both tokens and the immutable Owner ID remain server-only, not editable or visible in Telegram or SQLite. The application database and heartbeat are stored in the Docker-managed **named volume** `pasarguard-node-scheduler-data`, outside the two-file directory.

```bash
docker compose config --quiet
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose ps
docker compose logs --tail=40 scheduler
```

The new bot starts in **DRY-RUN** without a preset panel URL or target node. Open its private Telegram chat and send `/settings`. Configure the panel HTTPS origin, exact node ID/name/core, time zone, 24-hour time window, coefficients, polling interval, authorized admins and alert recipient. After validating the simulated behavior, the Owner can independently approve LIVE mode from `Settings → Mode → Enable LIVE`. LIVE requires verification of the configured PasarGuard node identity. Updates to panel/node/schedule always return to DRY-RUN.

The initial schedule defaults to `Asia/Tehran`, 02:00–07:00 coefficient `0` and the rest of the day coefficient `1`, with checks every 60 seconds. All operational values are changeable from Telegram and persist in SQLite.

## Migrate `fair-bots` safely from the old Git checkout

**Read before proceeding:** the previous deployment has `/opt/pasarguard-node-scheduler/.env`, a bind-mounted `data/` directory, and a LIVE scheduler. The SQLite database must be migrated to the new named Docker volume. If the older image has not yet imported the legacy environment settings, those values must remain in `.env` for the **first startup of the upgraded image**. Otherwise current LIVE permissions and node/schedule settings may be lost.

### A. Keep the existing directory and `.env` (do not delete anything yet)

```bash
cd /opt/pasarguard-node-scheduler
nano .env
chmod 600 .env
```

Add `TELEGRAM_OWNER_ID=YOUR_NUMERIC_ID` if missing. **Keep the existing panel URL, node, schedule, and legacy LIVE confirmation values for this first run.** If the old file contains `SCHEDULER_IMAGE`, ensure it points to `ghcr.io/h-zare-dev/pasarguard-node-scheduler:main`, or remove that line. Other old settings are only used for one-time migration. The directory stays `/opt/pasarguard-node-scheduler` throughout.

### B. Stop the old container and migrate its SQLite data

First check the source exists and inspect whether the destination volume has already been used:

```bash
test -f /opt/pasarguard-node-scheduler/data/scheduler.sqlite
docker volume inspect pasarguard-node-scheduler-data 2>/dev/null || true
```

If the named volume already holds a database, **stop and inspect it rather than copying over it**. For a first migration to an absent/empty destination volume:

```bash
cd /opt/pasarguard-node-scheduler
docker compose stop scheduler
docker volume create pasarguard-node-scheduler-data
docker run --rm --user 0:0 \
  -v /opt/pasarguard-node-scheduler/data:/from:ro \
  -v pasarguard-node-scheduler-data:/to \
  alpine:3.20 sh -ec \
  'test -f /from/scheduler.sqlite; cp -a /from/. /to/; chown -R 1000:1000 /to; chmod 700 /to; chmod 600 /to/scheduler.sqlite'
```

The one-off Alpine container **copies** the stopped database and exits. It does not build the scheduler, expose a port or start a second bot. Keep the existing `data/` directory as your recovery copy during the cutover.

### C. Replace only the Compose file and pull the GHCR image

```bash
cd /opt/pasarguard-node-scheduler
curl -fsSL https://raw.githubusercontent.com/h-zare-dev/pasarguard-node-scheduler/main/compose.yaml \
  -o compose.yaml.next
docker compose -f compose.yaml.next config --quiet
mv -- compose.yaml.next compose.yaml
docker compose config --quiet
docker compose pull scheduler
docker compose up -d --no-deps --force-recreate --wait scheduler
docker compose ps
docker compose logs --tail=60 scheduler
```

Check `/settings` in Telegram before removing any legacy env values. Confirm the actual panel URL, node identity, coefficients, schedule, admins, alerts and **LIVE/DRY-RUN** mode. The new code migrates legacy env settings to the copied SQLite database once. If the old bot was LIVE but the new bot is DRY-RUN, inspect the original LIVE confirmation in the old `.env` and enable LIVE deliberately from the Owner menu only after checking the target. Never run old and new bot containers simultaneously with the same Telegram token.

### D. Reduce `.env` to three secrets and clean the same directory

Only **after** the new bot is healthy and its settings are verified:

```bash
cd /opt/pasarguard-node-scheduler
nano .env
chmod 600 .env
docker compose up -d --no-deps --force-recreate --wait scheduler
docker compose logs --tail=40 scheduler
```

Remove all old optional `PANEL_BASE_URL`, `DRY_RUN`, schedule, node and allowlist lines from `.env`, keeping `TELEGRAM_BOT_TOKEN`, `PANEL_API_KEY` and `TELEGRAM_OWNER_ID`. The database is already authoritative for everything else. This restart verifies that the minimal file is sufficient.

**Only after checking that the bot is healthy, the Telegram settings are correct, and the named volume contains the database**, disable any old scheduler source updater and remove the obsolete tracked source items from the **same directory**. The following is a destructive, final cleanup; the old bind-mounted database in `data/` will no longer be recoverable unless you separately preserved a copy:

```bash
cd /opt/pasarguard-node-scheduler
systemctl disable --now pasarguard-scheduler-update.timer 2>/dev/null || true
docker compose ps
docker volume inspect pasarguard-node-scheduler-data
docker run --rm -v pasarguard-node-scheduler-data:/data:ro \
  alpine:3.20 test -s /data/scheduler.sqlite

# Run ONLY after the healthy new deployment and volume migration are confirmed:
rm -r -- .git .github src test docs scripts systemd data
rm -- Dockerfile README.md package.json .dockerignore .gitignore .env.example

ls -la /opt/pasarguard-node-scheduler
```

The directory is **never renamed or deleted**. Its final required contents are just `compose.yaml` and `.env`. If the actual directory contains any additional items, inspect them individually before cleanup. Do not delete the active Docker named volume.

## Updates: pull only

After a new successful `main` GitHub Actions release:

```bash
cd /opt/pasarguard-node-scheduler
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose ps
docker compose logs --tail=40 scheduler
```

No `git clone`, `git pull`, `docker build` or additional source files are needed. If Compose itself changes in a future release, download only the updated `compose.yaml` from the URL above. The named volume and `.env` persist across Docker image updates.

GHCR must be readable by the server. For a private GitHub package, authenticate to GHCR with a **read-only** package token stored securely through Docker login, not in `.env` or GitHub source. The package can alternatively be made public.

## Operations and rollback

```bash
cd /opt/pasarguard-node-scheduler
docker compose ps
docker compose logs --tail=80 scheduler
docker volume inspect pasarguard-node-scheduler-data
```

To stop only this bot, use `docker compose stop scheduler`. A stopped LIVE scheduler **cannot restore** the normal coefficient at the scheduled boundary, so check PasarGuard and manually correct the coefficient if necessary.

For a controlled image rollback, find the last known-good commit's immutable `:sha-...` tag in GHCR. Then run the old image just for this Compose invocation:

```bash
SCHEDULER_IMAGE=ghcr.io/h-zare-dev/pasarguard-node-scheduler:sha-YOUR_GOOD_COMMIT_SHA \
  docker compose up -d --no-deps --wait scheduler
```

The Docker volume is **not** removed on rollback. Avoid downgrading across incompatible database migrations without checking schema compatibility; prefer a forward fix. Stop/review any old systemd auto-update timer because it is intentionally no longer supported by this source-free production deployment.
