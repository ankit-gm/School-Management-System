FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base
RUN corepack enable pnpm
WORKDIR /app

FROM base AS deps
RUN apk add --no-cache python3 make g++ vips-dev libc6-compat openssl
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY packages/ packages/
COPY apps/api/ apps/api/
RUN pnpm --filter @sms/shared build && pnpm --filter @sms/api exec prisma generate && pnpm --filter @sms/api build

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS runner
RUN apk add --no-cache vips libc6-compat openssl && addgroup -S sms && adduser -S sms -G sms
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=sms:sms /app/node_modules ./node_modules
COPY --from=build --chown=sms:sms /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build --chown=sms:sms /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=sms:sms /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=sms:sms /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build --chown=sms:sms /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=sms:sms /app/apps/api/prisma ./apps/api/prisma
COPY --from=build --chown=sms:sms /app/apps/api/package.json ./apps/api/package.json
USER sms
EXPOSE 4000
CMD ["node", "apps/api/dist/src/main.js"]
