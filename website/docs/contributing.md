---
title: 'Contributing and releasing Merge Verdict'
sidebar_label: 'Contributing'
description: 'Run Merge Verdict locally with Node 24, execute quality gates, cut releases with scripts/release.sh, and publish multi-arch GHCR Docker images.'
keywords:
  - merge verdict contributing
  - release process
  - ghcr
  - multi-arch docker
  - local development
sidebar_position: 5
---

# Contributing & Releasing

## Local development

Requires Node 24 (see `.nvmrc`).

```bash
nvm use
npm install
cp .env.example .env   # switch DATABASE_URL to file:./var/dev.db
npm run dev
```

Before opening a PR, run the same checks as the `pre-push` hook:

```bash
npm run typecheck
npm run qoq:check
npm test
npm run build
```

Useful extras:

- `npm run test:run -- src/common/validate-dto.spec.ts` — run a single spec (`var/test.db` must exist; run `npm test` once first).
- `npm run qoq:fix` — auto-fix formatting and lint issues.
- `npx prisma migrate dev && npm run db:generate` — create a new SQLite migration and regenerate the Prisma client.

## Release model

Merge Verdict uses **Option B** ([ADR 0004](adr/0004-release-as-multi-arch-ghcr-image-with-compose.md)):

- **Artifact**: Multi-arch Docker image (`linux/amd64` + `linux/arm64`) published to `ghcr.io/ladamczyk-it/merge-verdict`, paired with a GitHub Release that attaches `docker-compose.yml` and `.env.example`.
- **Deployment**: Users download those two files (no `git clone` needed), fill `.env`, and run `docker compose pull && docker compose up -d`. Default `verdict.config.yaml`, `skills/`, and `docker/` CLI lockdown templates are baked into the image; users can still bind-mount their own config or skills.
- **Versioning**: `MERGE_VERDICT_VERSION` in [docker-compose.yml](https://github.com/ladamczyk-it/merge-verdict/blob/master/docker-compose.yml) defaults to the `package.json` version and is kept in sync automatically by the npm `version` lifecycle hook (`scripts/sync-compose-version.mjs`) and `./scripts/release.sh`. Set `MERGE_VERDICT_VERSION` in `.env` only to override it.

## How to cut a release

### Using the release script

Run from a clean working tree on `master`:

```bash
./scripts/release.sh 0.1.0
```

The script:

1. Checks the semver format, clean git tree, and that tag `v<version>` does not already exist.
2. Runs `typecheck`, `qoq:check`, `test`, and `build`.
3. If `package.json` is not yet at `<version>`, runs `npm version <version> -m "chore(release): v<version>"`, which also updates the default `MERGE_VERDICT_VERSION` in [docker-compose.yml](https://github.com/ladamczyk-it/merge-verdict/blob/master/docker-compose.yml) and commits them together. If it already matches, it ensures `docker-compose.yml` is synced and creates the annotated tag `v<version>`.
4. Prints the push command—it never pushes automatically.

When ready, publish:

```bash
git push --follow-tags
```

### What happens on tag push

[`.github/workflows/release.yml`](https://github.com/ladamczyk-it/merge-verdict/blob/master/.github/workflows/release.yml) runs automatically on `v*` tags:

1. Builds and pushes `ghcr.io/ladamczyk-it/merge-verdict` for `linux/amd64` and `linux/arm64` via Buildx + QEMU.
2. Tags the image with the full semver (`0.1.0`), `major.minor` (`0.1`), and `latest` (for non-prerelease tags).
3. Creates a GitHub Release with auto-generated release notes and attaches `docker-compose.yml` and `.env.example`.

### Manual steps (without the script)

```bash
npm run typecheck && npm run qoq:check && npm test && npm run build
# Skip `npm version` if package.json already matches the target version:
npm version 0.1.0 -m "chore(release): v0.1.0"   # or: git tag -a v0.1.0 -m "Release v0.1.0"
git push --follow-tags
```

### Before making releases public

- Replace `"license": "UNLICENSED"` and `"private": true` in [package.json](https://github.com/ladamczyk-it/merge-verdict/blob/master/package.json) with your chosen license.
- Review Anthropic's redistribution terms for `@anthropic-ai/claude-code` before switching the GHCR package visibility to **public**.
- When moving to standalone deployment (Option B), bake `docker/claude-settings.json`, `docker/agy-settings.json`, and `docker/empty.md` into the image and attach a deploy bundle to the GitHub Release.
