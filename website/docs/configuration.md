---
title: 'Merge Verdict configuration and operations'
sidebar_label: 'Configuration'
description: 'Configure Merge Verdict environment variables, API keys, verdict.config.yaml (skip_titles, webhook_delay_seconds), HTTP endpoints, health, and retries.'
keywords:
  - Merge Verdict configuration
  - verdict.config.yaml
  - webhook_delay_seconds
  - skip_titles
  - environment variables
  - ANTHROPIC_API_KEY
  - GEMINI_API_KEY
  - health endpoint
sidebar_position: 4
---

# Configuration & Operations

## Environment variables

Configured in `.env` (loaded at startup):

| Variable                     | Required | Default                                               | Description                                                                                                                            |
| ---------------------------- | -------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                       | No       | `3000`                                                | HTTP listen port. In Docker Compose, also controls `127.0.0.1:<PORT>:<PORT>`. Set in `.env` only, not your shell.                      |
| `MERGE_VERDICT_VERSION`      | No       | `1.0.0`                                               | Docker Compose image tag for `ghcr.io/ladamczyk-it/merge-verdict`. Set in `.env` only, not your shell.                                 |
| `DATABASE_URL`               | Yes      | —                                                     | SQLite connection URL. Docker: `file:/data/merge-verdict.db`. Local dev: `file:./var/dev.db`.                                          |
| `VERDICT_CONFIG_PATH`        | No       | `./verdict.config.yaml`                               | Path to YAML configuration file.                                                                                                       |
| `GITHUB_WEBHOOK_SECRET`      | Yes      | —                                                     | Shared secret used to verify `X-Hub-Signature-256` on incoming webhooks.                                                               |
| `GITHUB_APP_ID`              | Yes      | —                                                     | GitHub App ID.                                                                                                                         |
| `GITHUB_APP_PRIVATE_KEY`     | Yes      | —                                                     | GitHub App PEM private key (can be single-line with `\n` escapes).                                                                     |
| `GITHUB_APP_INSTALLATION_ID` | Yes      | —                                                     | Numeric App installation ID, or a comma-separated list of them. See [Installation IDs](#installation-ids).                             |
| `TARGET_EVENTS`              | No       | `opened,synchronize,reopened,ready_for_review,edited` | Comma-separated subset of those five `pull_request` actions. `edited` triggers a case only when the base branch changes.               |
| `CLAUDE_CODE_OAUTH_TOKEN`    | No       | —                                                     | Optional long-lived token from `claude setup-token`. Passed only to `claude`; replaces the `data/claude` login file.                   |
| `ANTHROPIC_API_KEY`          | No       | —                                                     | Optional Anthropic API key. Passed only to `claude`; takes precedence over `CLAUDE_CODE_OAUTH_TOKEN` and the `data/claude` login file. |
| `GEMINI_API_KEY`             | No       | —                                                     | Optional Gemini API key. Passed only to `agy` with `modelProvider: "gemini"` in `--settings`; replaces the `data/agy` login file.      |

### Installation IDs

- `GITHUB_APP_INSTALLATION_ID` takes one ID or a comma-separated list.
- Events from any other installation are ignored.
- A change takes effect only after `docker compose up -d --force-recreate`.
- Cases without a stored installation ID use the first one in the list.
- Cases of an ID removed from the list fail for good.

## `verdict.config.yaml`

Validated strictly at boot via `class-validator` (`VerdictConfig`). An invalid file stops startup.

```yaml
max_turns: 5
block_on_severities: ['BLOCKER']

# Seconds between a webhook and the review it starts, so that a last fix or reply gets in first.
# Another push starts the wait again, and a `/mv-review` comment skips it. 0 turns it off.
webhook_delay_seconds: 60

# Pull requests with a matching title get no review. Keys are owner/name, or '*' for every repository;
# values are case-sensitive JavaScript regexes.
# skip_titles:
#   '*': ['^chore\(deps\)']
#   'owner/name': ['^chore: sync with cli-template']

retry:
  poll_cron: '*/60 * * * * *'
  cli_timeout_seconds: 180
  max_retry_attempts: 10
  backoff_minutes: [2, 5, 15, 30, 60]

diff:
  ignore_globs:
    - '*.lock'
    - '*-lock.json'
    - '*-lock.yaml'
    - npm-shrinkwrap.json
    - go.sum
    - '**/*.min.js'
    - '**/dist/**'
    - '**/coverage/**'
    - '**/*.map'
    - '**/*.snap'
    - '*.svg'
    - '*.pdf'
  max_diff_bytes: 200000
  context_lines: 3

roles:
  prosecutor:
    engine: claude
    model: sonnet
    effort: medium
    skill_path: ./skills/prosecutor/SKILL.md
    tools: []
  attorney:
    engine: agy
    model: gemini-helium
    effort: high
    skill_path: ./skills/attorney/SKILL.md
    tools: ['read', 'grep', 'glob']
  judge:
    engine: claude
    model: opus
    effort: high
    skill_path: ./skills/judge/SKILL.md
    tools: ['read']
```

### Notable constraints

- **`skip_titles`**: Optional. Maps `owner/name` or `'*'` (every repository) to a list of case-sensitive JavaScript regexes, for example `'owner/name': ['^chore: sync with cli-template']`. A pull request whose title matches its repository's list or the `'*'` list opens no case and gets no comment. A renamed pull request is reviewed from its next push, reopen or ready-for-review.
- **`max_turns`**: Minimum `2`. Each turn is one CLI call; the judge runs after.
- **`webhook_delay_seconds`**: Optional integer from `0` to `3600`, default `60`. How long a webhook waits before the review starts (or before a post-verdict hint is posted), so that a last fix or reply gets in first. Another push restarts the wait; `0` turns the delay off. A `/mv-review` comment skips the wait—both when opening a new case (such as after a verdict, when a push only posts one hint) and by ending the wait of a case already queued for the same commit.
- **`block_on_severities`**: Subset of `BLOCKER`, `WARNING`, `NIT`. Controls which unresolved claims trigger `REQUEST_CHANGES` and which `MITIGATED` downgrades are permitted.
- **`retry.cli_timeout_seconds`**: Integer between `1` and `480` (kept well below the 10-minute stale lock window).
- **`diff.ignore_globs`**: A glob without `/` matches that filename in any directory (like `.gitignore`). The defaults include `*.svg` and `*.pdf` because Git treats SVGs and some PDFs as text, which can otherwise consume `max_diff_bytes`.
- **`diff.max_diff_bytes`**: Default `200000` (minimum `1`). Maximum byte size of the unified diff passed to the prosecutor; if files are truncated or left out, diff reading is incomplete and the PR cannot be approved.
- **`diff.context_lines`**: Affects only the diff shown to the prosecutor. Comment-line validation always checks against a separate 3-line-context diff matching GitHub.
- **`roles.<name>.tools`**: Only read-only `repo` MCP tools are permitted: `read`, `grep`, `glob`.
- **`agy` quirks**:
  - `agy` 1.6.x rejects `--effort` with `gemini-2.5-pro` and `gemini-4-helium`; use `gemini-helium`.
  - With `GEMINI_API_KEY` (`modelProvider: "gemini"`), `agy` 1.6.7 rejects `gemini-helium` with `--effort` (`--effort is not supported for model "gemini-helium"`), and the adapter always passes `--effort`. Startup rejects that combination; pick a Gemini API model such as `gemini-3.8-flash` (verified), `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, or `gemini-3.1-pro`.
  - Linux caps a single CLI argument at 131,071 bytes, and `agy` receives the prompt via `-p=...`. Keep `diff.max_diff_bytes` comfortably under 128 KiB if a role with a large prompt (like `prosecutor`) uses `agy`.

Changes to `verdict.config.yaml` take effect only after a restart:

```bash
docker compose up -d --force-recreate
```

## How do I skip pull requests by title?

Add the optional `skip_titles` map to `verdict.config.yaml` to ignore matching pull requests before opening a case or posting any comment:

```yaml
skip_titles:
  '*': ['^chore\(deps\)']
  'owner/name': ['^chore: sync with cli-template']
```

- **Keys**: Either `'*'` (applies to every repository) or an exact `owner/name` repository slug (matched case-insensitively, as on GitHub). Wildcard repository patterns such as `'acme/*'` are rejected at startup.
- **Patterns**: Lists of non-empty, valid **case-sensitive** JavaScript regular expressions tested against the pull request title. An empty pattern (`''`), non-string entry, or invalid regex stops startup validation.
- **Behavior**: Checked during `POST /webhooks/github` intake after the bot check and before the GitHub write-access check. A pull request whose title matches any rule under its repository key or under `'*'` opens no case in SQLite, posts no comment on GitHub, and receives HTTP `202`:

  ```json
  { "ignored": "the title matches a skip rule" }
  ```

- **Renamed pull requests**: Because `edited` events only start a case when the base branch changes, renaming a skipped pull request does not immediately trigger a review; it is reviewed from its next push (`synchronize`), `reopened`, or `ready_for_review` event.

Apply the configuration change and watch the logs for skipped deliveries:

```bash
docker compose up -d --force-recreate
docker compose logs -f merge-verdict
```

When a pull request title matches a rule, Merge Verdict logs:

```text
owner/name#42: skipped, the title matches a skip rule
```

## How do I delay reviews and control follow-up rounds?

Set `webhook_delay_seconds` in `verdict.config.yaml` (integer `0`–`3600`, default `60`) to wait before acting on incoming webhooks:

```yaml
webhook_delay_seconds: 60
```

- **Before a verdict**: An accepted `pull_request` webhook creates a `QUEUED` case with `startAfter` set `webhook_delay_seconds` ahead. Neither the opener comment nor the first turn runs until `startAfter` elapses. Another push during the wait supersedes the waiting case and restarts the timer, while a `/mv-review` comment ends the wait immediately. Set `webhook_delay_seconds: 0` to start immediately.
- **After a verdict**: Once a pull request has a resolved verdict (`RESOLVED_APPROVED`, `RESOLVED_CHANGES_REQUESTED`, or `RESOLVED_COMMENTED`), subsequent pushes do not open a new case automatically. The webhook returns HTTP `202`:

  ```json
  { "ignored": "a new review starts only on request" }
  ```

  After `webhook_delay_seconds` without another push, Merge Verdict posts one hint comment (``Code changed. If you want a new automatic review, comment `/mv-review`.``) on the pull request's main conversation. Pushing the already-reviewed commit back cancels the pending hint.

- **Starting the next round**: Commenting `/mv-review` (alone as the entire trimmed comment body) in the pull request's main conversation opens a new case (`isRequested: true`) immediately without waiting for `webhook_delay_seconds`, with or without new commits. If a `QUEUED` case for the same commit is already waiting out the delay, `/mv-review` ends its wait and marks it `isRequested: true` so it runs once right away instead of being ignored. Any GitHub user with write access can post it, even on pull requests excluded by `skip_titles` or the bot-author rule. Draft and closed pull requests are ignored.
- **Manual retries**: Calling `POST /cases/:id/retry` clears `startAfter` so the retried case runs without waiting out the delay again.

Apply a delay change and inspect a case's scheduling fields (`startAfter`, `isRequested`, `hintDueAt`, `hintedAt`):

```bash
docker compose up -d --force-recreate
curl -s http://127.0.0.1:3000/cases/1
```

A waiting webhook-triggered case includes fields such as:

```json
{
  "id": 1,
  "status": "QUEUED",
  "startAfter": "2027-01-01T12:01:00.000Z",
  "isRequested": false,
  "hintDueAt": null,
  "hintedAt": null
}
```

## How do I authenticate with API keys instead of interactive logins?

Instead of running interactive `claude auth login` and `agy login --no-browser` flows, you can configure optional API keys or an OAuth token in `.env`:

```dotenv
ANTHROPIC_API_KEY=sk-ant-...
# Or use a long-lived token from `claude setup-token` instead of ANTHROPIC_API_KEY:
# CLAUDE_CODE_OAUTH_TOKEN=
GEMINI_API_KEY=AIza...
```

- **Precedence and isolation**:
  - `ANTHROPIC_API_KEY` is passed only to `claude` and takes precedence over `CLAUDE_CODE_OAUTH_TOKEN` and the `data/claude` login file.
  - `CLAUDE_CODE_OAUTH_TOKEN` is passed only to `claude` when `ANTHROPIC_API_KEY` is unset or blank, replacing the `data/claude` login file.
  - `GEMINI_API_KEY` is passed only to `agy` and sets `modelProvider: "gemini"` in `--settings`, replacing the `data/agy` login file.
  - Blank or whitespace-only values are ignored and fall back to the next configured credential or login file. Health `--version` probes never receive auth environment variables.
- **Required model override for `GEMINI_API_KEY`**: Because `agy` 1.6.7 rejects `gemini-helium` with `--effort` under `modelProvider: "gemini"` and Merge Verdict always passes `--effort`, startup fails if any `agy` role uses `gemini-helium` while `GEMINI_API_KEY` is set:

  ```text
  roles.attorney: model "gemini-helium" is not supported with GEMINI_API_KEY (modelProvider: "gemini"); choose a Gemini API model such as gemini-3.8-flash
  ```

  Mount a custom `verdict.config.yaml` and set `roles.attorney.model` to a Gemini API model such as `gemini-3.8-flash` (verified), `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, or `gemini-3.1-pro`.

Recreate the container to apply `.env` and `verdict.config.yaml` changes, then verify auth via `/health`:

```bash
docker compose up -d --force-recreate
curl -s http://127.0.0.1:3000/health
```

`GET /health` reports `ok` for a CLI whenever its environment credential is non-empty (even if the corresponding `data/` login file is missing or expired) and never leaks key or token values:

```json
{
  "status": "ok",
  "checks": { "database": "ok", "claude": "ok", "agy": "ok" },
  "auth": { "claude": { "status": "ok" }, "agy": { "status": "ok" } }
}
```

## HTTP endpoints

| Method & Path                | Access                | Description                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /webhooks/github`      | Public (HMAC-signed)  | Receives `pull_request` and `issue_comment` events (`application/json`). Answers `202` with `{ caseId }` or `{ ignored }`, `401` on invalid signature, `400` on malformed payload, `503` if the GitHub access check or PR lookup fails.                                              |
| `GET /cases`                 | Localhost `Host` only | Lists cases newest first. Query params: `repo=owner/name`, `status=<CaseStatus>`, `limit` (default `50`, max `100`), `before=<caseId>`.                                                                                                                                              |
| `GET /cases/:id`             | Localhost `Host` only | Full case details, including `claims` and `events`. `404` if unknown.                                                                                                                                                                                                                |
| `POST /cases/:id/retry`      | Localhost `Host` only | Re-queues a `RETRY_WAIT` or `FAILED_PERMANENT` case (`202` with `{ caseId }`). Answers `409` if not retryable, not the newest case of its PR, or changed concurrently.                                                                                                               |
| `GET /stats/feedback`        | Localhost `Host` only | Categorized role feedback stats as JSON (counts, share, turn statuses, final claim outcomes, recent entries). Query params: `repo=owner/name`, `role=<RoleType>`, `task=CLAIMS\|DEFENSE\|EVALUATION\|VERDICT`, `since=<RFC3339>`.                                                    |
| `GET /stats/feedback/report` | Localhost `Host` only | Self-contained HTML preview of `/stats/feedback` (same query params, no JS or external assets). Open `http://127.0.0.1:3000/stats/feedback/report` from the host running Docker.                                                                                                     |
| `GET /health`                | Unauthenticated       | Checks SQLite (`SELECT 1`, 5 s timeout), `<cli> --version` for each configured engine (cached 60 s), and `auth` metadata (`claude`: `status`/`expiresAt`/`daysLeft`, `agy`: `status`). Returns `200` on `ok`/`expiring_soon` and `503` on failed checks or `missing`/`expired` auth. |

:::caution
The `/cases` and `/stats` routes have **no authentication**. `LocalHostGuard` rejects requests whose `Host` header is not `localhost`, `127.0.0.1`, or `[::1]` (403) to block DNS rebinding, but it is **not** a login. Expose only `/webhooks/github` to the internet. Note also that a web page open in a browser on the same machine can still send a `POST /cases/:id/retry` request.
:::

## Day-to-day operations

| Task                                                     | Command                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Start / upgrade to a released image                      | `docker compose pull && docker compose up -d`                                        |
| Build and run local source changes                       | `docker compose up -d --build` _(without `--build`, the cached image keeps running)_ |
| Apply `verdict.config.yaml` or host `agy` binary updates | `docker compose up -d --force-recreate`                                              |
| Tail logs                                                | `docker compose logs -f merge-verdict`                                               |
| List permanently failed cases                            | `curl -s "http://127.0.0.1:3000/cases?status=FAILED_PERMANENT"`                      |
| Retry a failed case                                      | `curl -X POST http://127.0.0.1:3000/cases/<id>/retry`                                |
| Check Claude login expiry                                | `docker compose run --rm merge-verdict claude auth status`                           |
| Check `agy` login status                                 | `docker compose run --rm merge-verdict agy login --status`                           |
| Re-authenticate Claude Code                              | `docker compose run --rm merge-verdict claude auth login`                            |
| Re-authenticate `agy`                                    | `docker compose run --rm merge-verdict agy login --no-browser`                       |

### What persists in `data/`

- `data/merge-verdict.db` — SQLite database containing all cases, claims, and turn events. Back this up if you want review history preserved.
- `data/claude/` — Container's Claude Code login state (sessions, plugins, backups, projects, file-history, and session-env are mounted as `tmpfs` and reset on every container start).
- `data/agy/` — Container's `agy` login state (skills, mcp, knowledge, conversations, brain, bin, plugin_data, and implicit are mounted as `tmpfs` and reset on every container start).
- Read-only overrides from `docker/` (`claude-settings.json`, `agy-settings.json`, `empty.md`) cover both CLIs' settings files and Claude's `CLAUDE.md` so no host allow rules apply.
