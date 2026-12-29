# Release as a multi-arch GHCR image with repo-based Docker Compose

Merge Verdict is released as a `linux/amd64` and `linux/arm64` Docker image on GitHub Container Registry (`ghcr.io/ladamczyk-it/merge-verdict`), built and tagged automatically on `v*` tags by `.github/workflows/release.yml`. Users still clone the repository to get `docker-compose.yml`, `.env.example`, `verdict.config.yaml`, `skills/`, and the read-only `docker/` overrides (Option A).

The image includes Node 24, `git`, `openssl`, Prisma migrations, `better-sqlite3`, and `@anthropic-ai/claude-code`. It does not include `agy` (not on npm; mounted from `~/.local/bin/agy`) or user CLI logins (`data/claude`, `data/agy`).

## Considered Options

- **Option A — Multi-arch GHCR image + cloned repo for Compose/config (chosen):** no Dockerfile or mount refactor, easy to edit `verdict.config.yaml` and `skills/`, and Raspberry Pi (`arm64`) hosts pull a prebuilt image instead of compiling locally.
- **Option B — Image + standalone release deploy bundle:** avoids cloning source code, but requires baking the `docker/` security overrides into the image and maintaining a separate bundle template. Revisit when opening releases to external users.
- **npm package or host install:** pushes Node 24, `git`, `openssl`, native `better-sqlite3`, and CLI version pinning onto every host.
