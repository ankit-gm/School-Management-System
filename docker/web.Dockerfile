FROM node:26-alpine AS base
RUN corepack enable pnpm
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile || pnpm install

FROM deps AS build
COPY packages/ packages/
COPY apps/web/ apps/web/
RUN pnpm --filter @sms/shared build && pnpm --filter @sms/web build

FROM node:26-alpine AS runner
RUN addgroup -S sms && adduser -S sms -G sms
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=sms:sms /app/apps/web/.next/standalone ./
COPY --from=build --chown=sms:sms /app/apps/web/.next/static ./apps/web/.next/static
USER sms
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
