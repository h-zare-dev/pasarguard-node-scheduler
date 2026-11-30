# Deploy and operate PasarGuard Node Scheduler

Ubuntu with Docker Engine and Docker Compose v2 is required. The server pulls the tested GHCR image; **do not run `docker build` or install Node.js on the server**. The scheduler needs a PasarGuard API key scoped to `nodes.read` and `nodes.update`, and one private Telegram bot token. Nothing needs access to PasarGuard's database.

## New installation on `main`

```bash
cd /opt
git clone --branch main https://github.com/h-zare-dev/pasarguard-node-scheduler.git
cd /opt/pasarguard-node-scheduler
mkdir -p data
chown 1000:1000 data
chmod 700 data
cp .env.example .env
nano .env
```

Put **only these three credentials** in the server's untracked `.env` (never paste actual values in a public issue, chat or screenshot):

```dotenv
TELEGRAM_BOT_TOKEN=YOUR_TELEGRAM_BOT_TOKEN
PANEL_API_KEY=YOUR_PASARGUARD_API_KEY
TELEGRAM_OWNER_ID=YOUR_NUMERIC_TELEGRAM_USER_ID
```

The Owner ID must be numeric (`from.id`), not a username, and is always permitted. Bot token, PasarGuard API key and immutable Owner ID are **never editable or displayed in Telegram**. Changing any of these secrets requires editing `.env` locally and recreating the container. The app accepts `_FILE` variants for the two secrets if provisioned via a secure secrets mount. Optional Compose override: `SCHEDULER_IMAGE=ghcr.io/h-zare-dev/pasarguard-node-scheduler:development` for a development environment; `:main` is the default.

```bash
chmod 600 .env
docker compose config --quiet
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose ps
docker compose logs --tail=40 scheduler
```

Expected on first start: `scheduler-started`, `mode:dry-run`, `telegram-polling-started`; no PasarGuard writes. Open the Telegram bot's **private** chat and send `/start` or `/settings`. Only the Owner sees `⚙️ Settings / Admins`.

Configure from Telegram, in this order:

1. `Settings → Panel`: HTTPS panel origin, e.g. `https://panel.example.com` (no `/api` suffix).
2. `Settings → Node`: the exact **ID,name,core ID** from PasarGuard (for example `66,IDDidicate-DE,1`). Fresh installs have no preset node and cannot enter LIVE until you choose one.
3. `Settings → Schedule`: time zone, start/end times, night and normal coefficient, interval. Defaults: `Asia/Tehran`, `02:00–07:00`, `0/1`, 60 seconds.
4. `Settings → Admins`: add/remove additional numeric Telegram user IDs. Additional admins can use status/control buttons but cannot change Settings. Each admin must first `/start` the bot to receive messages.
5. `Settings → Alerts`: choose the Owner or another authorized admin as notification recipient.
6. Test operational buttons while the bot displays `DRY-RUN` and inspect the panel; it **must not** change. Then, only when the Owner is ready, `Settings → Mode → Enable LIVE → Confirm`. This performs a fresh GET to verify the exact configured node identity before allowing any API writes.

All edits require a single-use confirmation valid for 60 seconds. Changing a panel/node/schedule setting automatically switches back to `DRY-RUN`, requiring another deliberate LIVE approval. The bot never uses `.env` to store these settings after initial migration.

## Upgrade an existing LIVE installation (e.g. `fair-bots`)

**Do not delete old `.env` settings before the new version has started once.** On its first launch the new version reads the previous `PANEL_BASE_URL`, node target, schedule, coefficients, old Telegram allowlist and alert recipient **once**, and stores them in existing `data/scheduler.sqlite`. Legacy LIVE mode transfers only if the original `.env` contains both `DRY_RUN=false` and `PRODUCTION_WRITE_CONFIRMATION=I_APPROVE_NODE_66_WRITES`; otherwise it starts safely in `DRY-RUN`. The existing API key remains in `.env` and never enters SQLite. The `data` directory must persist.

Before upgrading, verify the existing current coefficient and keep a copy of `.env` and `data/` **on the same server if you need recovery**. If the scheduler has already been running in LIVE, avoid a planned upgrade during the 02:00/07:00 changeover.

```bash
cd /opt/pasarguard-node-scheduler
git switch main
git pull --ff-only
nano .env
```

**Add `TELEGRAM_OWNER_ID=YOUR_NUMERIC_ID`**, leaving all existing settings/secret values in place for the **first startup**. Confirm the current `.env` has the desired approved `DRY_RUN` state. Then:

```bash
chmod 600 .env
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose logs --tail=40 scheduler
```

Open `/settings` in Telegram and check **all migrated values and LIVE/DRY-RUN mode**. Once the values are verified, you can simplify `.env` to exactly `TELEGRAM_BOT_TOKEN`, `PANEL_API_KEY` and `TELEGRAM_OWNER_ID` (plus optional `SCHEDULER_IMAGE` only when needed), then recreate the service to prove the database-backed configuration works:

```bash
nano .env
chmod 600 .env
docker compose up -d --no-deps --force-recreate --wait scheduler
docker compose logs --tail=40 scheduler
```

**Do not delete `data/scheduler.sqlite` or run `docker compose down -v`.** That database now contains your panel URL, target node, schedule, LIVE/DRY-RUN permission, admin IDs, audit and Telegram polling state. Without it you would have to configure the bot again. Removing other legacy `.env` lines *after migration* does not affect runtime settings. The three credentials stay server-side.

## Normal operation and manual updates (no auto-update required)

For `fair-bots`, skip auto-update installation entirely. Review and merge changes to `main` yourself and then deploy only on demand:

```bash
cd /opt/pasarguard-node-scheduler
git pull --ff-only
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose ps
docker compose logs --tail=60 scheduler
```

To pause all scheduler activity without affecting any other Docker service:

```bash
docker compose stop scheduler
```

**Important:** Stopping a LIVE scheduler during a special-rate window does not restore the normal coefficient on its own. Check the panel and restore the normal value manually if needed.

## Optional one-minute server-side main auto-updater

This is **optional** and currently **not needed on `fair-bots`**. On a host where you explicitly want automatic updates after your manual merge to `main`:

```bash
cd /opt/pasarguard-node-scheduler
bash scripts/install-auto-update.sh
systemctl list-timers --all pasarguard-scheduler-update.timer
journalctl -u pasarguard-scheduler-update.service -n 40 --no-pager
```

The updater accepts the default `:main` GHCR image or one `SCHEDULER_IMAGE=...:main` line, verifies that the published Docker image revision matches the reviewed commit, and deploys only `scheduler` after a health check. It never changes `.env`, SQLite or LIVE approval. Don't activate the alternative GitHub Actions SSH deploy simultaneously.

Stop auto-updates while keeping the bot running:

```bash
systemctl disable --now pasarguard-scheduler-update.timer
```

The GitHub Actions SSH deploy job is separately gated by `AUTO_DEPLOY_ENABLED=true`, reviewed GitHub environment secrets/variables and the exact published commit; it remains off by default. Both deployment paths preserve the database-backed mode and other settings.

## Troubleshooting and safety

```bash
docker compose ps
docker compose logs --tail=100 scheduler
docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q scheduler)"
```

- `Missing secret PANEL_API_KEY` or `TELEGRAM_BOT_TOKEN`: set it on the server in `.env` and recreate. **No secret can be fixed in Telegram.**
- `TELEGRAM_OWNER_ID must be a positive integer`: add your numeric Telegram ID to `.env` and recreate.
- No Telegram response: send `/start` to the correct bot's private chat. The Owner ID must match. Only one instance can poll each bot token.
- `Panel URL not configured`: use `Settings → Panel`, then select/verify the target node, all while `DRY-RUN`.
- `Node identity mismatch`: check the target ID, exact name and core ID in PasarGuard before enabling LIVE; mismatches fail closed.
- HTTP 401/403: check the PasarGuard API key and the `nodes.read` / `nodes.update` permissions on the server.
- Data permission errors: `data/` must remain writable by UID 1000 and mounted at `/data`; permissions should be 700 for the directory and 600 for SQLite.
- If Telegram cannot deliver alerts, they stay in the SQLite outbox for retry; the API key is not included in notifications.

Switching to `DRY-RUN` prevents **future** writes but does not revert a previously changed coefficient. Disabling the node via Telegram is a separate, explicitly confirmed action that may affect connectivity.
