# PasarGuard Node Scheduler

An independent **Docker + SQLite + Telegram** scheduler for PasarGuard 5.6.0. Docker images are built by GitHub Actions and published to GHCR; production servers only pull images. No exposed HTTP ports, PasarGuard database access, or Docker socket are required.

## Minimal server configuration

The server's untracked `.env` needs **three values only**:

```dotenv
TELEGRAM_BOT_TOKEN=YOUR_BOT_TOKEN
PANEL_API_KEY=YOUR_PASARGUARD_API_KEY
TELEGRAM_OWNER_ID=YOUR_NUMERIC_TELEGRAM_ID
```

Both tokens and the immutable Owner ID remain **server-only**. The PasarGuard API key **cannot be viewed or changed in Telegram**. Keep `.env` at `chmod 600` and never send it to anyone. Optional `SCHEDULER_IMAGE` selects a non-default image; default is GHCR `:main`.

All operational settings are managed through the **Owner's private Telegram chat → `/settings`** (or `⚙️ Settings / Admins`):

| Menu | Owner-managed settings |
| --- | --- |
| Panel | HTTPS PasarGuard panel URL |
| Node | Node ID, exact node name, core configuration ID |
| Schedule | IANA time zone, start/end (`HH:MM`), night/normal coefficients (0–10), reconciliation interval (30–3600s) |
| Mode | `DRY-RUN` / `LIVE` (with explicit confirmation) |
| Admins | Add/remove additional numeric Telegram user IDs |
| Alerts | Select an authorized Telegram admin to receive notifications |

An Owner-only one-time Telegram confirmation is required for every change. **Edits to panel, node or schedule force `DRY-RUN`**; returning to `LIVE` requires a separate confirmation and an exact ID/name/core verification against PasarGuard. A fresh installation is `DRY-RUN` until its Owner configures it. Other admins can use the operational buttons but **cannot** open or change Settings, change LIVE mode, or manage admins.

Settings, admin IDs and audit history persist inside `data/scheduler.sqlite`, surviving container recreations and image updates. The environment contains no schedule, node ID, panel URL or alert-recipient values after migration. Existing installations automatically import their former `.env` settings **once** when run with the new image, provided the old `.env` values have not already been deleted. See the migration instructions below before updating a LIVE instance.

## Scheduler behavior

Defaults before Owner customization: **no panel URL or target node** (must be set in Telegram), `Asia/Tehran`, 02:00–07:00 coefficient `0`, otherwise coefficient `1`, once per minute. Older installs retain their legacy node 66 (`IDDidicate-DE`, core 1) identity during first migration. Schedules may span midnight. After restart or panel downtime the next reconciliation catches up automatically.

- The schedule adjusts **only** `usage_coefficient`; it never enables/disables the node implicitly.
- Telegram offers status, activity, manual night/normal coefficient, independent enable/disable, and pause/resume controls. All mutations require expiring, single-use confirmations.
- Manual coefficient overrides last until the next schedule boundary. Pausing in LIVE restores the configured normal coefficient first.
- API calls use an exact node ID/name/core identity check and partial `PUT` fields (`usage_coefficient` or `status`), followed by verification. `DRY-RUN` never writes to PasarGuard.
- SQLite keeps confirmations, audit, Telegram polling offset and a retryable alert outbox. A single active bot instance per Telegram token is required.

## CI, image release and deployment

GitHub Actions validates PRs with syntax tests, mocked API/Telegram tests, Compose validation and a Docker build, without publishing the PR image. Successful pushes to `development` publish the `:development` image; successful pushes to `main` publish `:main`, `:latest` and an immutable `:sha-<commit>` tag.

Deployment is **manual by default**. The optional server-side systemd timer checks for a reviewed `main` image every minute, verifies the image revision, pulls it and waits for healthy rollout; it never changes `.env` or the persisted LIVE/DRY-RUN setting. The alternative GitHub Actions SSH deploy job is off by default. The Owner merges PRs manually.

On the user's `fair-bots` server, no auto-update installation is required: manual `git pull --ff-only`, `docker compose pull scheduler` and `docker compose up -d --no-deps --wait scheduler` suffice.

Detailed setup, **safe existing-server migration**, operating procedures and rollback: [docs/deployment.md](docs/deployment.md).

## Local tests

```bash
npm run check
npm test
```

## Operational boundaries

- The Telegram bot only accepts **private chat** messages from the Owner or explicitly authorized admins.
- The PasarGuard API key belongs only in server `.env` (or a supported `_FILE` secret), never in SQLite, a bot menu, an action, or GitHub Actions.
- Anyone with privileged Docker/host access can inspect container environment variables. Protect server credentials accordingly.
- An image rollout cannot guarantee an exact-second action during server/network/panel downtime; check the current coefficient before deliberately stopping a LIVE scheduler at the end of a night window.
- Run one scheduler container per token/node schedule. Duplicates can produce conflicting updates or Telegram `getUpdates` errors.

## Project layout

```text
src/config.js       Bootstrap secrets, one-time legacy migration, setting validation
src/store.js        SQLite settings, admins, audit, confirmations, alerts
src/telegram.js     Owner-only Settings UI and private-chat operational controls
src/schedule.js     Dynamic time-zone schedule and manual overrides
src/scheduler.js    Serialized reconciles and Owner-approved mode/config mutations
src/pasarguard.js   Identity-checked PasarGuard API client
src/main.js        Health, timers, container lifecycle
test/              Unit, mock API and Telegram security tests
docs/deployment.md Deployment, migration, manual and optional auto-update guides
scripts/            GHCR health-checked deployments and optional updater
```

## License

Private operational project; no open-source license is granted by this repository's contents.
