# Release as a multi-arch GHCR image with standalone Compose files

Merge Verdict is released as a `linux/amd64` and `linux/arm64` Docker image on GitHub Container Registry (`ghcr.io/ladamczyk-it/merge-verdict`), built and tagged automatically on `v*` tags by `.github/workflows/release.yml`. Each GitHub Release attaches `docker-compose.yml` and `.env.example`, so users can install without cloning the repository (Option B).

The image includes Node 24, `git`, `openssl`, Prisma migrations, `better-sqlite3`, `@anthropic-ai/claude-code`, default `verdict.config.yaml`, `skills/`, and the `docker/` CLI lockdown templates (copied into place on every container start by `/usr/local/bin/entrypoint.sh`). It does not include `agy` (not on npm; mounted from `~/.local/bin/agy`) or user CLI logins (`data/claude`, `data/agy`).

## Considered Options

- **Option A — Multi-arch GHCR image + cloned repo for Compose/config:** no Dockerfile or mount refactor, and kernel-enforced `:ro` bind mounts for `docker/*`, but forces every user to clone the source repo.
- **Option B — Image + standalone release deploy files (chosen):** users download only `docker-compose.yml` and `.env.example`, with optional volume mounts to override `verdict.config.yaml` or `skills/`. Trade-off: CLI lockdown files are refreshed on every start from `root:root` `0444` image templates rather than kernel `:ro` bind mounts (while `--restricted` / `--tools ''` / `--settings` flags remain enforced per CLI call).
- **npm package or host install:** pushes Node 24, `git`, `openssl`, native `better-sqlite3`, and CLI version pinning onto every host.
