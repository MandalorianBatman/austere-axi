# austere-axi in cloud mode on Railway (docs/railway.md): the review server with its cloud listener on $PORT,
# behind Railway's HTTPS edge, its state on the service's volume at /state, and the pinned `multica` CLI.
# Build from the repository root: RAILWAY_DOCKERFILE_PATH=deploy/railway/Dockerfile.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The same tarball `npm publish` would ship: dist, skills, types, README, LICENSE.
RUN npm run build && mkdir /out && npm pack --pack-destination /out
# multica CLI 0.8.1 (the same commit, b1ea927, as the multica backend), checked against its release checksum.
ARG MULTICA_VERSION=0.8.1
ARG MULTICA_SHA256=38790b3c2da8a4f2916a4e772482786268187109741bdb8a8ab61f7c73fda0a0
RUN node -e "fetch(process.argv[1]).then(r=>{if(!r.ok)throw new Error(r.status);return r.arrayBuffer()}).then(b=>require('fs').writeFileSync('/tmp/multica.tgz',Buffer.from(b)))" \
    "https://github.com/multica-ai/multica/releases/download/v${MULTICA_VERSION}/multica-cli-${MULTICA_VERSION}-linux-amd64.tar.gz" \
  && echo "${MULTICA_SHA256}  /tmp/multica.tgz" | sha256sum -c - \
  && tar -xzf /tmp/multica.tgz -C /out multica

FROM node:${NODE_VERSION}-bookworm-slim
# procps: `ps`, which the server uses to find the unit that runs a process. ca-certificates: the CLI's HTTPS.
RUN apt-get update \
  && apt-get install -y --no-install-recommends procps ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/ /tmp/pkg/
RUN npm install -g --no-audit --no-fund /tmp/pkg/austere-axi-*.tgz \
  && install -m 0755 /tmp/pkg/multica /usr/local/bin/multica \
  && rm -rf /tmp/pkg \
  && npm cache clean --force
COPY deploy/railway/entrypoint.sh /usr/local/bin/austere-entrypoint
RUN chmod 0755 /usr/local/bin/austere-entrypoint
# HOME=/tmp: the multica CLI's saved login lives on the container's own disk, never on the volume.
ENV AUSTERE_AXI_STATE_DIR=/state \
  AUSTERE_AXI_NO_OPEN=1 \
  AUSTERE_AXI_NO_TAILSCALE=1 \
  OPENUI_TELEMETRY_DISABLED=1 \
  HOME=/tmp
# No `USER node`: the entrypoint starts as root to fix the volume's owner, then runs everything as node.
# Railway ignores HEALTHCHECK; its own check is set on the service: path /cloud/health on $PORT.
# --verbose: the server log (tokens cut to their last 4 characters) also goes to Railway's deploy log.
ENTRYPOINT ["/usr/local/bin/austere-entrypoint"]
CMD ["server", "--persist", "--cloud", "--verbose"]
