# DevPod: development pod image.
# Every tool version is pinned on purpose: the stream-json parser depends on the CLI
# version, and Spec Kit command names change between releases. Bump them deliberately.

ARG NODE_IMAGE=node:22.24.0-trixie-slim
ARG UV_VERSION=0.13.15

FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM ${NODE_IMAGE}

ARG CLAUDE_CODE_VERSION=2.1.332
ARG SPEC_KIT_VERSION=v1.5.0
ARG GRAPHIFYY_VERSION=0.9.129

# Debian trixie ships Python 3.13 (graphifyy needs >= 3.11.5).
# bubblewrap + socat are the prerequisites of the Claude Code sandbox on Linux (F0-03).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        openssh-client \
        ripgrep \
        jq \
        python3 \
        bubblewrap \
        socat \
        tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=uv /uv /uvx /usr/local/bin/

# Python tools go to a shared location so the non-root user can run them,
# and always use the system interpreter (no downloads at runtime).
ENV UV_TOOL_DIR=/opt/uv/tools \
    UV_TOOL_BIN_DIR=/usr/local/bin \
    UV_PYTHON_PREFERENCE=only-system \
    UV_PYTHON=python3 \
    UV_NO_CACHE=1

RUN uv tool install "graphifyy==${GRAPHIFYY_VERSION}" \
    && uv tool install specify-cli --from "git+https://github.com/github/spec-kit.git@${SPEC_KIT_VERSION}"

# Claude Code CLI, pinned; the auto-updater stays off so the version only changes here.
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1

# CLI permission and sandbox rules as managed settings: highest precedence, not hidden by
# the /home/dev/.claude volume and not loosened by a cloned repo's .claude/settings.json.
# The sandbox (bubblewrap) needs the container to run with seccomp=unconfined (F0-04).
COPY claude-settings.json /etc/claude-code/managed-settings.json

# Non-root user `dev` (reuses uid/gid 1000 from the base image's `node` user).
RUN groupmod -n dev node \
    && usermod -l dev -d /home/dev -m node \
    && mkdir -p /workspace/projects /workspace/data /home/dev/.claude \
    && chown -R dev:dev /workspace /home/dev

USER dev
WORKDIR /workspace
ENV HOME=/home/dev

# Placeholder until F0-04 adds entrypoint.sh and the server.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bash"]
