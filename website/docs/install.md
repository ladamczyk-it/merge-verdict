---
title: 'Install Merge Verdict with Docker Compose'
sidebar_label: 'Installation'
description: 'Install Merge Verdict with Docker Compose on Linux or Raspberry Pi, configure the GitHub App webhook, authenticate Claude Code and agy, and use /mv-review.'
keywords:
  - Merge Verdict install
  - Docker Compose
  - self-hosted Docker
  - GitHub App
  - Raspberry Pi
  - Claude Code
  - Antigravity CLI
  - '/mv-review'
sidebar_position: 2
---

# Installation Guide

This guide walks through installing Merge Verdict with **Docker Compose** on Linux, including specific notes for running it on a **Raspberry Pi**.

## Prerequisites

- A Linux host (x86_64 or ARM64) with **Docker** and **Docker Compose** (`docker compose`).
- A **Claude** subscription (or an `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`) for Claude Code CLI, installed inside the image as `@anthropic-ai/claude-code@2.1.356`.
- The **Antigravity (`agy`)** binary installed on the host at `~/.local/bin/agy` (not distributed via npm; mounted read-only into the container), authenticated via interactive login or `GEMINI_API_KEY`.
- A way to expose **only** the `/webhooks/github` path over HTTPS to GitHub (e.g., reverse proxy, Cloudflare Tunnel, or Tailscale Funnel). Do **not** expose the whole port publicly—the `/cases` routes have no login.

:::note
Running on a Raspberry Pi? Complete Steps 1–6, and check the **[Raspberry Pi notes](#raspberry-pi-notes)** section before starting the container.
:::

## 1. Create and install the GitHub App

Merge Verdict authenticates strictly as a GitHub App so it posts as `<app-name>[bot]`. Personal access tokens (`GITHUB_TOKEN`) are not supported.

1. Go to GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Set the **Webhook URL** (can be updated later once your tunnel/proxy is running) to `https://<your-public-host>/webhooks/github`.
3. Set a strong **Webhook secret** and save it for `.env`.
4. Under **Repository permissions**, grant only:
   - **Pull requests**: Read and write
   - **Contents**: Read and write _(required by GitHub to resolve and reopen review threads)_
   - **Issues**: Read-only _(without it GitHub does not offer the **Issue comment** event)_
5. Under **Subscribe to events**, check **Pull request** and **Issue comment**. An App that already exists needs the same permission and event; each installation must then approve the new permission before comments arrive.
6. Create the app, then **Generate a private key** (downloads a `.pem` file).
7. _(Optional)_ Upload [`docs/assets/github-app-icon.png`](https://github.com/ladamczyk-it/merge-verdict/blob/master/docs/assets/github-app-icon.png) under **Display information → Logo** as the app avatar.
8. Note the **App ID**.
9. Install the app on the repositories you want reviewed (**Install App**). Copy the **Installation ID** from the end of the installation settings URL (digits only).

   To serve another organization with the same server:

   1. Make the App public (in the App settings, **Advanced → Make public**). A private App can be installed only on its owner's account.
   2. Have an owner of the organization install it.
   3. Add the new Installation ID to `GITHUB_APP_INSTALLATION_ID`, **after** the current one, separated by a comma. Keep the oldest first.
   4. Recreate the container: `docker compose up -d --force-recreate`.

   Reinstalling the App gives a new Installation ID, so update the list after a reinstall.

:::tip
On every reviewed repository, enable **Dismiss stale pull request approvals when new commits are pushed** under branch protection rules. Merge Verdict does not manually withdraw an earlier approval when new commits arrive.
:::

## 2. Download Compose files and configure `.env`

No `git clone` is required for standard deployments—each GitHub Release attaches `docker-compose.yml` and `.env.example`:

```bash
mkdir -p merge-verdict && cd merge-verdict
curl -fsSLO https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/.env.example -o .env
```

Default `verdict.config.yaml` and `skills/` are baked into the image. To customize them, download or create your own copies and uncomment the optional volume mounts in `docker-compose.yml`.

Edit `.env` and fill in your GitHub App credentials while keeping the container values:

```dotenv
PORT=3000
DATABASE_URL="file:/data/merge-verdict.db"
VERDICT_CONFIG_PATH=./verdict.config.yaml

GITHUB_WEBHOOK_SECRET=your_webhook_secret
GITHUB_APP_ID=123456
# One id, or several separated by commas; keep the oldest first
GITHUB_APP_INSTALLATION_ID=78901234
# Keep the entire PEM on one line using literal \n for line breaks:
GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n"

TARGET_EVENTS=opened,synchronize,reopened,ready_for_review,edited
```

Only set `PORT` in `.env` (do not export `PORT` in your shell), because Docker Compose interpolates shell env vars for the port mapping while the container reads `.env`.

## 3. Create the `data/` mount points

Create these directories and placeholder files **before** starting Docker. If Docker creates them automatically, they will be owned by `root` and the container (running as uid `1000`) will fail to write logins or the database.

```bash
(
  umask 077
  mkdir -p data/claude/{plugins,backups,projects,sessions,session-env,file-history}
  mkdir -p data/agy/{skills,mcp,plugin_data,knowledge,conversations,brain,bin,implicit}
)
```

### If your host user is not uid/gid `1000`

Check your user ID with `id -u` and `id -g`. If either is not `1000` (say `1001`), update two files before building:

1. In `Dockerfile`, add before the `WORKDIR` of the second stage:
   ```dockerfile
   RUN groupmod -o -g 1001 node && usermod -u 1001 node
   ```
2. In `docker-compose.yml`, change `uid=1000,gid=1000` to `uid=1001,gid=1001` on every `tmpfs` entry.

Do **not** use Docker Compose's `user:` directive, because it resets `HOME` to `/`.

## 4. Authenticate both CLIs inside the container

The container stores its own logins in `data/claude` and `data/agy`, separate from your host's `~/.claude` and `~/.gemini`.

### Claude Code

```bash
docker compose run --rm merge-verdict claude auth login
```

Open the printed URL in any browser (e.g., on your laptop), sign in, and paste the authorization code back into the terminal. Verify it:

```bash
docker compose run --rm merge-verdict claude auth status
```

Expect `"loggedIn": true`. Note the `loginExpiresAt` field (roughly 4 weeks out) and re-run `claude auth login` before it expires.

### Antigravity (`agy`)

```bash
docker compose run --rm merge-verdict agy login --no-browser
```

Open the printed URL in a browser, sign in, and paste the code back. Verify it:

```bash
docker compose run --rm merge-verdict agy login --status
```

Expect `Signed in`.

### Alternative: API keys or OAuth token

Instead of interactive logins, you can set optional credentials in `.env` (see [Environment variables](./configuration.md#environment-variables)):

```dotenv
ANTHROPIC_API_KEY=sk-ant-...
# Or a long-lived token from `claude setup-token` (used when ANTHROPIC_API_KEY is unset or blank):
# CLAUDE_CODE_OAUTH_TOKEN=
GEMINI_API_KEY=AIza...
```

- **`ANTHROPIC_API_KEY`**: Passed only to `claude`. Takes precedence over `CLAUDE_CODE_OAUTH_TOKEN` and the `data/claude` login file.
- **`CLAUDE_CODE_OAUTH_TOKEN`**: Long-lived token from `claude setup-token`. Passed only to `claude`; replaces the `data/claude` login file.
- **`GEMINI_API_KEY`**: Passed only to `agy`, adding `modelProvider: "gemini"` in `--settings`. Replaces the `data/agy` login file. Because `gemini-helium` is rejected with `--effort` under `modelProvider: "gemini"` (`agy` 1.6.7), startup fails if an `agy` role uses it; mount a custom `verdict.config.yaml` and set `roles.attorney.model` to a Gemini API model such as `gemini-3.8-flash`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, or `gemini-3.1-pro`.

Blank or whitespace-only values are ignored and fall back to the next configured credential or login file. `GET /health` reports `ok` for a CLI whenever its env credential is non-empty, even if the login file is missing or expired.

## 5. Pull and start the service

Merge Verdict is released as a prebuilt multi-arch Docker image (`linux/amd64` and `linux/arm64`) at `ghcr.io/ladamczyk-it/merge-verdict`.

If the GHCR package is **private**, log in once with a GitHub token that has `read:packages`:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-username> --password-stdin
```

Pull the image and start the container:

```bash
docker compose pull
docker compose up -d
```

To build from local source instead (e.g., for a custom host UID/GID or unreleased changes), clone the repo and run `docker build -t ghcr.io/ladamczyk-it/merge-verdict:0.2.0 .`.

Startup automatically applies pending SQLite migrations (`node build/src/prisma/migrate.js`) to create/update `/data/merge-verdict.db`.

Check the container and health endpoint:

```bash
docker compose ps
curl -s http://127.0.0.1:3000/health
```

A healthy response is HTTP `200` with:

```json
{
  "status": "ok",
  "checks": { "database": "ok", "claude": "ok", "agy": "ok" },
  "auth": { "claude": { "status": "ok" }, "agy": { "status": "ok" } }
}
```

:::info
An `ok` entry in `checks` means the CLI binary started and answered `--version` within 5 seconds. The `auth` object checks each configured engine's environment credential (`ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` for `claude`, `GEMINI_API_KEY` for `agy`) or its `data/` login file (reporting `expiresAt` and `daysLeft` for interactive Claude logins).
:::

## 6. Wire up the GitHub webhook

In your **GitHub App settings** (not per-repository webhooks):

1. **Payload URL**: `https://<your-public-host>/webhooks/github`
2. **Content type**: `application/json` _(form-encoded payloads are silently ignored)_
3. **Secret**: same value as `GITHUB_WEBHOOK_SECRET`
4. **Events**: **Pull request** and **Issue comment**

Make sure your reverse proxy or tunnel forwards **only** `/webhooks/github` to `http://127.0.0.1:3000/webhooks/github` and blocks everything else (`/cases`, `/health`, etc.).

## Raspberry Pi notes

Merge Verdict runs cleanly on a Raspberry Pi as long as you account for architecture, memory, and headless access:

1. **Architecture check for `agy`**:
   The Docker image uses `node:24-slim` (Debian, glibc), which provides multi-arch builds for both `amd64` and `arm64`. Confirm your Pi's architecture:

   ```bash
   uname -m
   ```

   On 64-bit Raspberry Pi OS (`aarch64`), ensure `~/.local/bin/agy` is the **Linux ARM64** binary and executable (`chmod +x ~/.local/bin/agy`). Test it directly on the host (`~/.local/bin/agy --version`) before starting Docker.

2. **Native module builds & prebuilt image**:
   Using the published `linux/arm64` image (`docker compose pull`) avoids compiling `better-sqlite3` on the Pi. If you build locally with `--build` and `npm ci` fails compiling `better-sqlite3`, install `python3 make g++` in the build stage of `Dockerfile`.

3. **UID/GID**:
   Default Raspberry Pi OS users are typically `1000:1000`, matching the container. Still verify with `id -u` and `id -g`.

4. **`tmpfs` and RAM**:
   `docker-compose.yml` mounts `/tmp/merge-verdict` as a `tmpfs` (RAM-backed filesystem) for fast, ephemeral PR clones. On a Pi with 2–4 GB RAM, reviewing very large repositories (Merge Verdict caps clones at 1 GiB / 100,000 tree entries) can exhaust memory. If needed, lower the clone size limits or watch RAM with `free -h` during your first review.

5. **Inspecting `/cases` remotely**:
   The container binds only to `127.0.0.1:3000` on the Pi, and `LocalHostGuard` only accepts `Host` headers of `localhost`, `127.0.0.1`, or `[::1]`. To inspect cases from your laptop, use SSH port forwarding:

   ```bash
   ssh -L 3000:127.0.0.1:3000 pi@<pi-hostname>
   # Then locally:
   curl http://localhost:3000/cases
   ```

6. **Slow networks / CPU**:
   Pulling the prebuilt GHCR image is much faster than building locally on a Pi. Runtime CPU/RAM usage is low because the heavy LLM inference happens remotely on Anthropic/Google servers. If CLI calls time out on a slow connection, raise `retry.cli_timeout_seconds` in `verdict.config.yaml` (maximum `480`).

7. **Boot persistence**:
   `docker-compose.yml` sets `restart: unless-stopped`, so the container comes back automatically after a Pi reboot once Docker starts.

## Verify your first review

1. Open a small test pull request on an installed repository using a user account that has **write access** (not a draft, not a bot).
2. Watch logs:
   ```bash
   docker compose logs -f merge-verdict
   ```
3. Inspect the case locally:
   ```bash
   curl -s http://127.0.0.1:3000/cases | head -c 500
   ```
4. Confirm Merge Verdict opens inline review threads (if any claims are raised) and posts a single final review titled `Approved by Merge Verdict`, `Changes requested by Merge Verdict`, or `Reviewed by Merge Verdict without approval`.

## How do I request another review with `/mv-review`?

A review triggered by a `pull_request` webhook starts `webhook_delay_seconds` (default `60`) after the webhook arrives, and another push during the wait restarts the timer so a last fix or reply gets in first.

Once a pull request has a verdict, later pushes do not open a new case automatically. After the delay, Merge Verdict posts one hint comment in the pull request's main conversation:

```text
Code changed. If you want a new automatic review, comment `/mv-review`.
```

To start a review right away—either for the next round after a verdict or to skip the wait on a queued commit—post a comment in the pull request's **main conversation** whose entire trimmed text is `/mv-review`:

- **No delay**: `/mv-review` skips `webhook_delay_seconds` and starts immediately. If a case for the same commit is already queued and waiting out the delay, `/mv-review` ends its wait and runs that case once right away.
- **Who can run it**: Any GitHub user (not a bot) with **write access** to the repository.
- **When it runs**: Works with or without new commits, and also overrides `skip_titles` and the bot-author rule. Comments that mention `/mv-review` alongside other text are ignored.
- **Skipped states**: Draft and closed pull requests are not reviewed.
- **Required App setup**: Your GitHub App must have **Issues: Read-only** permission and subscribe to the **Issue comment** event (existing installations must approve the permission update before comments arrive).

Inspect the requested review locally:

```bash
curl -s "http://127.0.0.1:3000/cases?limit=5"
```

The returned case entry includes `"isRequested": true` and a `"startAfter"` timestamp set immediately (no `webhook_delay_seconds` wait), moving into `IN_PROGRESS` as soon as the queue is free.

## Troubleshooting

| Symptom                                                                         | Cause & Fix                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook gets `503`                                                              | GitHub write-access check (or pull request lookup for `/mv-review`) failed transiently. GitHub does not auto-retry failed deliveries—redeliver from the App's **Advanced → Recent Deliveries** tab.                                                                                                                                                                                                              |
| Webhook returns `{"ignored": ...}`                                              | Check the installation ID is in the `GITHUB_APP_INSTALLATION_ID` list, event is `pull_request` or a `/mv-review` comment, action is in `TARGET_EVENTS`, PR is open and not a draft, its title matches no `skip_titles` rule, author or commenter is not a bot and has write access. After a verdict, new pushes return `{"ignored": "a new review starts only on request"}` until someone comments `/mv-review`. |
| Case stuck in `FAILED_PERMANENT`                                                | Run `GET /cases?status=FAILED_PERMANENT`, inspect `lastError`, fix the cause (often an expired CLI login or config error), then `POST /cases/:id/retry`. `is not listed in GITHUB_APP_INSTALLATION_ID` in `lastError` means the case belongs to an installation ID removed from the list.                                                                                                                        |
| `claude` fails with auth error                                                  | Login expired (~4 weeks). Run `docker compose run --rm merge-verdict claude auth login` and restart, or set `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` in `.env` and run `docker compose up -d --force-recreate`.                                                                                                                                                                                           |
| `agy` fails with auth error                                                     | Run `docker compose run --rm merge-verdict agy login --no-browser` and confirm `agy login --status` prints `Signed in`, or set `GEMINI_API_KEY` in `.env` with a supported Gemini API model.                                                                                                                                                                                                                     |
| Startup fails with `model "gemini-helium" is not supported with GEMINI_API_KEY` | `agy` 1.6.7 rejects `gemini-helium` with `--effort` under `modelProvider: "gemini"`. Mount a custom `verdict.config.yaml` and set `roles.attorney.model` to a Gemini API model such as `gemini-3.8-flash`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, or `gemini-3.1-pro`, then recreate the container.                                                                                            |
| `This pull request is too large to review`                                      | The prompt exceeded `agy`'s 131,071-byte CLI argument cap. Split the PR or lower `diff.max_diff_bytes` in `verdict.config.yaml`.                                                                                                                                                                                                                                                                                 |
| Permission error writing `data/`                                                | Host directory ownership doesn't match container uid `1000`. Fix ownership (`chown`) or adjust uid/gid per Step 3.                                                                                                                                                                                                                                                                                               |

## Local development (without Docker)

For hacking on Merge Verdict locally (requires Node 24 from `.nvmrc`):

```bash
nvm use
npm install
cp .env.example .env   # switch DATABASE_URL to file:./var/dev.db
npm run dev
```

Useful scripts:

- `npm test` — regenerates Prisma client, resets `var/test.db`, runs Jest with coverage.
- `npm run typecheck` — generates Prisma client and runs `tsc --noEmit`.
- `npm run qoq:check` — runs lint, format, knip, duplication, and disable-justification checks.
- `npm run build` — generates Prisma client and compiles NestJS into `build/`.

Note that under `npm run dev`, the service listens on all network interfaces and `agy` still sees your host skills/MCP servers. Use it only on trusted networks.
