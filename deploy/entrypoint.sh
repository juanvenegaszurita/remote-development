#!/usr/bin/env bash
# Pod entrypoint: checks the environment, configures git and starts the server.
set -euo pipefail

# Non-negotiable: an API key would replace the subscription in `claude -p`.
if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  echo "entrypoint: ANTHROPIC_API_KEY is set; remove it, the pod must use CLAUDE_CODE_OAUTH_TOKEN" >&2
  exit 1
fi
unset ANTHROPIC_API_KEY

if [[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]]; then
  # Not fatal: an admin can sign in with Claude from the app (F19), which saves the token.
  echo "entrypoint: note: CLAUDE_CODE_OAUTH_TOKEN is empty; sign in from the app (Sesión de Claude) or claude -p will not authenticate" >&2
fi

# Volumes may be mounted empty: recreate the layout.
mkdir -p /workspace/projects /workspace/data /home/dev/.claude /home/dev/.cursor

# Commit identity and safe defaults. Credentials are never stored here:
# Publish passes the project token to git only during push (GIT_ASKPASS).
git config --global user.name "${GIT_AUTHOR_NAME:-DevPod}"
git config --global user.email "${GIT_AUTHOR_EMAIL:-devpod@localhost}"
git config --global init.defaultBranch main
# `git pull` with diverged branches (GitHub has commits the pod lacks, and vice versa)
# stops with "You have divergent branches" when no strategy is set. Merge: the local
# commits keep their hashes and Publish's fast-forward push then succeeds.
git config --global pull.rebase false
git config --global --unset-all credential.helper 2>/dev/null || true

# SQLite lives in /workspace/data, outside the projects folder (the CLI sandbox denies it).
export DATABASE_PATH="${DATABASE_PATH:-/workspace/data/devpod.sqlite}"
node /app/apps/server/dist/db/migrate-cli.js

exec node /app/apps/server/dist/index.js
