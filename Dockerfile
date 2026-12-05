# syntax=docker/dockerfile:1
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /build
RUN npm install --global pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/frontend/package.json apps/frontend/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/social/package.json packages/social/package.json
COPY packages/storage/package.json packages/storage/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/wire-schema/package.json packages/wire-schema/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY apps/backend apps/backend
COPY apps/frontend apps/frontend
COPY packages/shared packages/shared
COPY packages/social packages/social
COPY packages/storage packages/storage
COPY packages/ui packages/ui
COPY packages/wire-schema packages/wire-schema
ARG CAELESTIS_BUILD_ID=development
ENV CAELESTIS_BUILD_ID=$CAELESTIS_BUILD_ID CAELESTIS_TARGET=node
RUN pnpm --filter @caelestis/backend... --filter @caelestis/frontend... build
RUN pnpm --filter @caelestis/backend deploy --prod --legacy /output/apps/backend
RUN pnpm --filter @caelestis/frontend deploy --prod --legacy /output/apps/frontend
RUN cp -R apps/frontend/build /output/apps/frontend/build

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
ARG CAELESTIS_BUILD_ID=development
LABEL org.opencontainers.image.source="https://github.com/mia-cx/Caelestis" \
      org.opencontainers.image.revision=$CAELESTIS_BUILD_ID \
      cx.mia.caelestis.runtime="node" \
      cx.mia.caelestis.runtime.version="24.22.3"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIRECTORY=/data CAELESTIS_BUILD_ID=$CAELESTIS_BUILD_ID
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends --only-upgrade libpcre2-8-0 perl-base apt libapt-pkg6.0 \
       libpam0g libpam-modules libpam-modules-bin libpam-runtime zlib1g \
    && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules/npm /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg
RUN mkdir /data /objects && chown node:node /data /objects
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

FROM runtime AS backend
COPY --from=build /output/apps/backend ./apps/backend
CMD ["node", "apps/backend/dist/node/main.js"]

FROM oven/bun:1.4.2-debian@sha256:4f6e31d1a54d6a3dd312daef655fc998101b5043d52e12592ac293ef04b9bc73 AS bun

FROM backend AS backend-bun
USER root
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
# Existing operator commands and health checks use the image's selected runtime.
RUN ln -sf /usr/local/bin/bun /usr/local/bin/node
LABEL cx.mia.caelestis.runtime="bun" cx.mia.caelestis.runtime.version="1.4.2"
USER node
CMD ["bun", "apps/backend/dist/node/main.js"]

FROM runtime AS frontend
COPY --from=build /output/apps/frontend ./apps/frontend
CMD ["node", "apps/frontend/node/main.mjs"]
