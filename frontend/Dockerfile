# glibc, to match the distroless Debian 13 runtime below: Yarn installs the sharp
# binary for the libc it runs on, and the standalone trace copies that one into
# the runtime image. A musl install there leaves sharp unloadable, and Next then
# serves every /_next/image request as the unresized original.
FROM node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a AS base

# Install dependencies only when needed
FROM base AS deps
WORKDIR /app

# Next's standalone file tracer needs physical files to produce a minimal
# runtime image. Local, CI, and Docker all use the node-modules linker;
# YARN_NODE_LINKER remains an explicit override so an accidental yarnrc
# change cannot switch the image back to PnP.
COPY package.json yarn.lock .yarnrc.yml ./
RUN corepack enable \
    && YARN_NODE_LINKER=node-modules YARN_ENABLE_GLOBAL_CACHE=false YARN_ENABLE_HARDENED_MODE=true yarn install --immutable

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
# Keep enough headroom for Next's compiler and TypeScript child processes on
# the 8 GiB CI/Docker worker; each child inherits this limit.
ENV NODE_OPTIONS="--max-old-space-size=3072"
# Analytics are optional. Supply your own public project settings when building.
ARG NEXT_PUBLIC_POSTHOG_KEY=
ARG NEXT_PUBLIC_POSTHOG_HOST=
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_BASE_DOMAIN=
ARG BASE_DOMAIN_URL=
ENV NEXT_PUBLIC_BASE_DOMAIN=$NEXT_PUBLIC_BASE_DOMAIN
ENV BASE_DOMAIN_URL=$BASE_DOMAIN_URL

ARG APP_VERSION=dev
ARG API_BASE_URL=http://localhost:8000
# NEXT_DEPLOYMENT_ID is deliberately not set here: Next.js copies that env var
# into deploymentId verbatim, bypassing the sanitization in next.config.ts, and
# release tags like v0.14.3 contain dots the deploymentId charset forbids.
ENV NEXT_PUBLIC_APP_VERSION=$APP_VERSION
ENV API_BASE_URL=$API_BASE_URL
ENV TAO_IMMUTABLE_BUILD=1

RUN corepack enable \
    && YARN_NODE_LINKER=node-modules yarn run build \
    && find /app/public -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.map' \) -delete

# Production image, copy all the files and run next. The runtime is distroless:
# no shell, no package manager, and no busybox, so a compromised process cannot
# spawn tooling. Pinned by digest, and that digest ships the same Node 24.22.1
# the toolchain and build stages use, so every environment runs one version.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:78f07ef1b5ea71ad7c055df15d0dd8997f2d288f9158623c4d4ae3d765b7d50d AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Automatically leverage output traces to reduce image size
# https://nextjs.org/docs/advanced-features/output-file-tracing
COPY --from=builder --chown=nonroot:nonroot /app/.next/standalone ./

USER nonroot

EXPOSE 3000
ENV PORT=3000
# The runtime ships no shell and no wget, so the probe uses the image's own Node
# binary. Exec form is required because there is no shell to parse a command, and
# the absolute path is required because the entrypoint's Node is not on PATH.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
    CMD ["/nodejs/bin/node", "-e", "require('http').get({host:'127.0.0.1',port:3000,path:'/health'},response=>process.exit(response.statusCode===200?0:1)).on('error',()=>process.exit(1))"]

# server.js is created by next build from the standalone output
# https://nextjs.org/docs/pages/api-reference/config/next-config-js/output
ENV HOSTNAME="0.0.0.0"
CMD ["server.js"]
