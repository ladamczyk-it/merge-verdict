<p align="center">
  <img src="docs/assets/logo.svg" width="128" height="128" alt="Merge Verdict logo" />
</p>

# Merge Verdict

Automated GitHub pull request reviews run as a debate between three AI roles: a **prosecutor** raises claims, an **attorney** defends or concedes them from the code, and a **judge** settles deadlocks and writes the closing summary.

## Why Merge Verdict

- **Higher-signal reviews**: Adversarial debate filters out weak claims before they stay open on a PR. The attorney must back every defense or `MITIGATED` downgrade with a verified quote from the repository.
- **Deterministic verdict**: Application code—not an LLM—decides `APPROVE`, `REQUEST_CHANGES`, or `COMMENT` from claim states, `block_on_severities`, and diff coverage.
- **Uses your existing subscriptions**: Runs the Claude Code and Antigravity (`agy`) CLIs in a single self-hosted Docker container backed by SQLite. No Redis or separate LLM API keys.
- **Built for untrusted PR code**: Roles start in an empty temp directory with native file/shell tools disabled and read the clone only through a read-only `repo` MCP server. Outbound comments are sanitized and verified against the real diff.

**Code and pull request text are sent to Anthropic and Google.** The container also holds your logins to both CLIs (`data/claude` and `data/agy`, reachable under `/data`). `agy` can search the web during a review and no deny rule stops it.

## Quick start (Docker)

Prerequisites: a Linux host with Docker Compose, a Claude subscription, `agy` at `~/.local/bin/agy`, and a [GitHub App](docs/install.md#1-create-and-install-the-github-app) (Pull requests + Contents read/write, subscribed to **Pull request**).

```bash
# 1. Download Compose files from the latest GitHub Release (no git clone needed)
mkdir -p merge-verdict && cd merge-verdict
curl -fsSLO https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/.env.example -o .env

# 2. Fill in secrets in .env (see docs/install.md for GitHub App setup)

# 3. Create mount points so Docker does not create them as root
(
  umask 077
  mkdir -p data/claude/{plugins,backups,projects,sessions,session-env,file-history}
  mkdir -p data/agy/{skills,mcp,plugin_data,knowledge,conversations,brain,bin,implicit}
)

# 4. Log both CLIs in inside the container (open printed URL, paste code back)
docker compose run --rm merge-verdict claude auth login
docker compose run --rm merge-verdict agy login --no-browser

# 5. Pull the prebuilt image (amd64 / arm64), start, and check health
docker compose pull
docker compose up -d
curl -s http://127.0.0.1:3000/health
```

If the GHCR package is private, run `docker login ghcr.io` first. Default `verdict.config.yaml` and `skills/` are baked into the image—uncomment their volume mounts in `docker-compose.yml` to customize them.

Point your GitHub App webhook (`application/json`) to `https://<your-public-host>/webhooks/github`. Expose **only** `/webhooks/github`—the `/cases` routes have no login.

## Local development

```bash
nvm use
npm install
cp .env.example .env   # switch DATABASE_URL to file:./var/dev.db
npm run dev
```

`npm test` runs the test suite, and `npm run qoq:check` runs the quality gates.

## Documentation

- **[Overview](docs/index.md)** — High-level concept and review flow.
- **[Installation Guide](docs/install.md)** — Full GitHub App, Docker, webhook, **Raspberry Pi**, verification, and troubleshooting guide.
- **[Architecture & Decisions](docs/architecture.md)** — Trust boundaries, Mermaid diagrams (components, debate state machine, case lifecycle), follow-up reviews, and key design decisions.
- **[Configuration & Operations](docs/configuration.md)** — Env vars, `verdict.config.yaml`, HTTP routes, upgrades, and maintenance.
- **[Contributing & Releasing](docs/contributing.md)** — Local dev checks and cutting multi-arch GHCR releases.
- **[Glossary](GLOSSARY.md)** — Domain terms used across the code and docs.
- **ADRs**: [0001: `repo` MCP server](docs/adr/0001-roles-read-code-through-our-own-server.md) · [0002: Code decides the verdict](docs/adr/0002-the-code-decides-the-verdict.md) · [0003: Stenographer is code](docs/adr/0003-the-stenographer-is-code.md) · [0004: Multi-arch GHCR release](docs/adr/0004-release-as-multi-arch-ghcr-image-with-compose.md)
