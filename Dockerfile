# Debian, not Alpine: the agy binary needs glibc.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
# --legacy-peer-deps skips @prisma/client's optional peers (prisma CLI, Studio,
# PGlite, effect, typescript — ~240 MB) that plain `npm ci --omit=dev` still installs.
RUN npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund \
  && find node_modules/@prisma/client/runtime -type f \
    ! -name 'client.*' \
    ! -name 'index-browser.*' \
    ! -name 'query_compiler_fast_bg.sqlite.*' \
    -delete \
  && rm -rf node_modules/better-sqlite3/deps \
  && find node_modules -type f \( \
    -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.md' \
  \) -delete

FROM node:24-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git openssl \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g --no-audit --no-fund @anthropic-ai/claude-code@2.1.356 \
  && rm -rf /root/.npm \
    /usr/local/lib/node_modules/npm \
    /usr/local/lib/node_modules/corepack \
    /opt/yarn-v* \
    /usr/local/include \
    /usr/local/bin/npm \
    /usr/local/bin/npx \
    /usr/local/bin/corepack \
    /usr/local/bin/yarn \
    /usr/local/bin/yarnpkg
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/prisma/migrations ./prisma/migrations
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/verdict.config.yaml ./verdict.config.yaml
COPY --from=build --chown=node:node /app/skills ./skills
COPY --chown=root:root docker/claude-settings.json docker/agy-settings.json docker/empty.md ./docker/
RUN chmod 0555 /app/docker && chmod 0444 /app/docker/*
COPY --chown=root:root --chmod=0555 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
USER node
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["sh", "-c", "node build/src/prisma/migrate.js && exec node build/src/main.js"]
