#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <version>  (example: $0 0.1.0)" >&2
  exit 1
fi

version="$1"
tag="v${version}"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Error: version must be semver without a leading 'v' (got: ${version})" >&2
  exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Error: working tree is not clean. Commit or stash changes first." >&2
  exit 1
fi

if git rev-parse -q --verify "refs/tags/${tag}" >/dev/null; then
  echo "Error: tag ${tag} already exists." >&2
  exit 1
fi

echo "==> Running checks..."
npm run husky:pre-push

current_version="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json', 'utf8')).version")"

if [[ "$current_version" != "$version" ]]; then
  echo "==> Bumping package.json and docker-compose.yml from ${current_version} to ${version}..."
  npm version "$version" -m "chore(release): ${tag}"
else
  node scripts/sync-compose-version.mjs
  if ! git diff --quiet docker-compose.yml; then
    echo "==> Syncing docker-compose.yml to ${version}..."
    git add docker-compose.yml
    git commit -m "chore(release): sync docker-compose version to ${tag}"
  fi
  echo "==> package.json is already at ${version}; creating annotated tag ${tag}..."
  git tag -a "$tag" -m "Release ${tag}"
fi

echo ""
echo "Ready to publish ${tag}. Review the commit/tag, then run:"
echo "  git push --follow-tags --no-verify"
echo ""
echo "That triggers .github/workflows/release.yml to build and push:"
echo "  ghcr.io/ladamczyk-it/merge-verdict:${version} (linux/amd64, linux/arm64)"
echo "and create the GitHub Release for ${tag}."
