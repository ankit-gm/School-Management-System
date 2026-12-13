FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base
RUN corepack enable pnpm
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY packages/ packages/
COPY apps/web/ apps/web/
RUN pnpm --filter @sms/shared build && pnpm --filter @sms/web build

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS runner
RUN addgroup -S sms && adduser -S sms -G sms
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=sms:sms /app/apps/web/.next/standalone ./
COPY --from=build --chown=sms:sms /app/apps/web/.next/static ./apps/web/.next/static
USER sms
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
