#!/bin/sh
# GIT_ASKPASS for the clone, fetch and push the server runs with a project token.
# It holds no secret: it echoes the token from that one git process's environment.
# Installed root-owned (0755) so the user that runs `claude` cannot replace it.
case "$1" in
  Username*) echo "x-access-token" ;;
  *) printf '%s\n' "$DEVPOD_GIT_TOKEN" ;;
esac
