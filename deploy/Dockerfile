# DevPod: development pod image.
# Every tool version is pinned on purpose: the stream-json parser depends on the CLI
# version, and Spec Kit command names change between releases. Bump them deliberately.

ARG NODE_IMAGE=node:22.24.0-trixie-slim
ARG UV_VERSION=0.13.15

FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

# ---- Build: compile the server and the PWA, keep production dependencies only ----
FROM ${NODE_IMAGE} AS build
# Toolchain for native modules (better-sqlite3); it stays in this stage only.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
COPY scripts scripts
# The commit this image is built from (Coolify gives it as SOURCE_COMMIT): the build writes it,
# with the version of each app, in a version.json that the server and the PWA compare (F36).
ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
RUN npm run build -w @devpod/shared -w @devpod/server -w @devpod/web \
    && node scripts/stamp-version.mjs \
    && npm prune --omit=dev

# ---- Runtime: the pod ----
FROM ${NODE_IMAGE}

ARG CLAUDE_CODE_VERSION=2.1.332
# Browser for Claude's tests (F7-03): the MCP server and the Chromium build of its Playwright.
ARG PLAYWRIGHT_MCP_VERSION=0.0.87
# Runtimes per project (F7-04): mise and the SHA-256 of its release binaries.
ARG MISE_VERSION=v2026.12.8
ARG MISE_SHA256_AMD64=c2857f0ac537563ddd883127d8f7f8278d9cce7bf3705559eb4bf19ff7116b1d
ARG MISE_SHA256_ARM64=75b611916d658173af128abce62c8b9ed1614e1e902d65b036098db0366f6b8b
ARG TARGETARCH
ARG SPEC_KIT_VERSION=v1.5.0
ARG GRAPHIFYY_VERSION=0.9.129
# MCP server of the Gmail connector (IMAP/SMTP with an app password, F12).
ARG MCP_EMAIL_SERVER_VERSION=1.20.2

# openssh-client also gives `ssh-keygen`, which makes the deploy keys DevPod adds to GitHub and
# Coolify (F20); no other package is needed for that.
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
    && uv tool install specify-cli --from "git+https://github.com/github/spec-kit.git@${SPEC_KIT_VERSION}" \
    && uv tool install "mcp-email-server==${MCP_EMAIL_SERVER_VERSION}"

# Claude Code CLI, pinned; the auto-updater stays off so the version only changes here.
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1

# Cursor's CLI, the second AI provider (F22). OFF by default, so the image is the one it was
# before: build with --build-arg INSTALL_CURSOR=1 to add it. It uses Cursor's official installer,
# which does not take a version, so this is the one tool here that is not pinned; and the install
# could not be tried when this was written, so check the build the first time. It is copied out of
# root's home to /opt (the Cursor sandbox sees /opt and /usr read-only) and linked into the PATH.
ARG INSTALL_CURSOR=0
RUN if [ "${INSTALL_CURSOR}" = "1" ]; then \
        curl -fsSL https://cursor.com/install | bash \
        && mkdir -p /opt/cursor-agent \
        && cp -a /root/.local/share/cursor-agent/. /opt/cursor-agent/ \
        && ln -s "$(ls -d /opt/cursor-agent/versions/*/cursor-agent | head -n 1)" /usr/local/bin/cursor-agent \
        && cursor-agent --version \
        && rm -rf /root/.local /root/.cache; \
    fi

# Playwright's MCP server and the Chromium it was built for (F7-03), outside the user's home
# so the browser sandbox can mount them read-only. --with-deps adds Chromium's libraries;
# the headless shell is not installed (the MCP server uses the full Chromium).
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    PLAYWRIGHT_MCP_CLI=/usr/local/lib/node_modules/@playwright/mcp/cli.js
RUN npm install -g "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" \
    && cd /usr/local/lib/node_modules/@playwright/mcp \
    && node "$(dirname "$(node -p 'require.resolve("playwright/package.json")')")/cli.js" \
        install --with-deps --no-shell chromium \
    && npm cache clean --force \
    && rm -rf /var/lib/apt/lists/* /root/.cache
# mise installs the runtime versions a project asks for (F7-04) into a folder of the
# workspace volume, shared by every project; DevPod runs it, Claude and the apps use its shims.
RUN case "${TARGETARCH:-amd64}" in \
        amd64) arch=x64; sum="${MISE_SHA256_AMD64}" ;; \
        arm64) arch=arm64; sum="${MISE_SHA256_ARM64}" ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /usr/local/bin/mise \
        "https://github.com/jdx/mise/releases/download/${MISE_VERSION}/mise-${MISE_VERSION}-linux-${arch}" \
    && echo "${sum}  /usr/local/bin/mise" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/mise
# Claude gets the test tools (apps in a sandbox, the browser, runtimes) in every turn.
ENV DEVPOD_DEV_TOOLS=on \
    MISE_DATA_DIR=/workspace/tools/mise

# CLI permission and sandbox rules as managed settings: highest precedence, not hidden by
# the /home/dev/.claude volume and not loosened by a cloned repo's .claude/settings.json.
# The sandbox (bubblewrap) needs the container to run with seccomp=unconfined (F0-04).
COPY deploy/claude-settings.json /etc/claude-code/managed-settings.json
# GIT_ASKPASS for the server's clone/fetch/push: root-owned, so the user that runs
# `claude` (the same as the server's) cannot replace it to catch a project token.
COPY --chown=root:root --chmod=0755 deploy/git-askpass.sh /usr/local/libexec/devpod/git-askpass
# Pseudo-terminal for `claude setup-token` (F19): the sign-in from the app runs the CLI through
# it. Python 3 is already in the image (Graphify, Spec Kit), and the script uses only its
# standard library, so there is no native module to build. Root-owned for the same reason as
# the askpass: the user that runs `claude` cannot replace it.
COPY --chown=root:root --chmod=0755 deploy/claude-pty.py /usr/local/libexec/devpod/claude-pty

# Non-root user `dev` (reuses uid/gid 1000 from the base image's `node` user).
RUN groupmod -n dev node \
    && usermod -l dev -d /home/dev -m node \
    && mkdir -p /workspace/projects /workspace/data /home/dev/.claude /home/dev/.cursor \
    && chown -R dev:dev /workspace /home/dev

# Server (build output and production dependencies only) and entrypoint.
COPY --from=build --chown=root:root /app/package.json /app/
COPY --from=build --chown=root:root /app/node_modules /app/node_modules
COPY --from=build --chown=root:root /app/packages/shared/package.json /app/packages/shared/
COPY --from=build --chown=root:root /app/packages/shared/dist /app/packages/shared/dist
COPY --from=build --chown=root:root /app/apps/server/package.json /app/apps/server/
COPY --from=build --chown=root:root /app/apps/server/dist /app/apps/server/dist
COPY --from=build --chown=root:root /app/apps/web/dist /app/apps/web/dist
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/entrypoint.sh

USER dev
WORKDIR /workspace
ENV HOME=/home/dev \
    NODE_ENV=production \
    PORT=3000

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
