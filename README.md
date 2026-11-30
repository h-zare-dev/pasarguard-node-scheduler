# PasarGuard Node Scheduler

A lightweight **Node.js 24 + SQLite + Telegram** controller for PasarGuard. Schedule usage coefficients, choose the target node, manage admins, and switch safely between LIVE and DRY-RUN using the Owner's private Telegram chat.

## Production: one image, two files

The production server needs **no Git checkout, source code, Dockerfile, Node.js installation, build scripts, or GitHub Actions runner**. It only needs:

```text
/opt/pasarguard-node-scheduler/
  compose.yaml     # Pull the GHCR image; never build locally
  .env             # Three server-only secrets
```

SQLite and the heartbeat live in the **Docker-managed named volume** `pasarguard-node-scheduler-data` (not in a project source directory). No host ports or Docker socket are exposed to the bot.

Set only these values in the untracked `.env`:

```dotenv
TELEGRAM_BOT_TOKEN=YOUR_BOT_TOKEN
PANEL_API_KEY=YOUR_PASARGUARD_API_KEY
TELEGRAM_OWNER_ID=YOUR_NUMERIC_TELEGRAM_ID
```

The tokens and immutable Owner ID **never appear in Telegram menus or SQLite**. Keep `.env` at mode `600` and do not send its contents to anyone. A PasarGuard API key requires only `nodes.read` and `nodes.update`.

To start or update the service after GitHub Actions publishes a new main image:

```bash
cd /opt/pasarguard-node-scheduler
docker compose pull scheduler
docker compose up -d --no-deps --wait scheduler
docker compose ps
```

For the one-time fresh installation, obtaining just `compose.yaml`, safely migrating an existing LIVE install on `fair-bots`, and removing old source files **without renaming the directory**, see [docs/deployment.md](docs/deployment.md). **Existing users must migrate the old bind-mounted database and legacy `.env` settings before deleting old source files.**

## GitHub Actions: test, build, publish

The single workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs JavaScript syntax tests, unit/mock API/Telegram tests and Compose validation. Only after a successful **push or manual workflow run on `main`** does the second job build the application **once on GitHub-hosted runners**, publish to GHCR, and confirm the immutable image tag:

| Tag | Purpose |
| --- | --- |
| `ghcr.io/h-zare-dev/pasarguard-node-scheduler:main` | Latest tested main image used by production Compose |
| `:sha-<full-commit-sha>` | Immutable reference for reproducibility or rollback |
| `:latest` | Convenience tag |

PRs only execute validations; they neither build a Docker image nor publish. There is **no server-side Git updater or automatic SSH deployment**. A production update happens only when the server operator runs `docker compose pull` and `docker compose up`.

## Owner-only Telegram settings

Only the Owner (`TELEGRAM_OWNER_ID`) can open `/settings` and change:

| Section | Managed values |
| --- | --- |
| Panel | HTTPS PasarGuard panel origin |
| Node | Exact node ID, name, and core configuration ID |
| Schedule | Time zone, `HH:MM` start/end, night and normal usage coefficients (0–10), reconciliation interval (30–3600 s) |
| Mode | DRY-RUN or LIVE |
| Admins | Add/remove numeric Telegram user IDs |
| Alerts | Which authorized admin receives notifications |

Changes use one-time, 60-second confirmations. Changing the panel, target or schedule forces DRY-RUN; returning to LIVE requires a separate Owner confirmation and verified node identity. New installs have no configured target or panel URL and cannot make writes until explicitly configured. Settings and authorized admins persist in SQLite. The PasarGuard API key is **only** in `.env` and cannot be displayed or changed inside Telegram.

Additional authorized admins can use ordinary private-chat operations: status, recent activity, manual coefficient, enable/disable node, and pause/resume schedule. Manual overrides last until the next schedule boundary. The schedule alters the usage coefficient but never enables a disabled node; API writes are partial and verified by a fresh read.

The initial schedule defaults to `Asia/Tehran`, coefficient `0` between 02:00–07:00 and `1` otherwise. The Owner can change every operational setting in Telegram. Alerts are queued in SQLite when Telegram is unavailable. Only one running scheduler instance per bot token is supported.

## Local development (not required on the server)

```bash
npm run check
npm test
docker build -t pasarguard-node-scheduler:local .
```

The production image is built only by the GitHub workflow, never by executing this local example on production.

## License

Private operational project; no open-source license is granted by this repository's contents.
