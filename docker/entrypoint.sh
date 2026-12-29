#!/bin/sh
set -eu

# Refresh CLI lockdown files from the read-only image copies on every start.
# Only copy when the target directory exists and is writable (e.g. during auth login or server start).
if [ -d /home/node/.claude ] && [ -w /home/node/.claude ]; then
  install -m 0644 /app/docker/claude-settings.json /home/node/.claude/settings.json
  install -m 0644 /app/docker/empty.md /home/node/.claude/CLAUDE.md
fi

if [ -d /home/node/.gemini/antigravity-cli ] && [ -w /home/node/.gemini/antigravity-cli ]; then
  install -m 0644 /app/docker/agy-settings.json /home/node/.gemini/antigravity-cli/settings.json
fi

exec "$@"
