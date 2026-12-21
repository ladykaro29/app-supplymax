# Build Stage
FROM node:20-alpine AS builder
WORKDIR /app
RUN apk add --no-cache libc6-compat

# Install dependencies
COPY package.json package-lock.json* ./
RUN npm ci --include=dev

# Copy source code
COPY . .

# --- BUILD-TIME SETUP ---
ENV NEXT_TELEMETRY_DISABLED=1

# Strip any leaked .env files defensively
RUN rm -f .env .env.local .env.production .env.development

# 1. Generate Prisma Client for Alpine target
RUN npx prisma generate

# 2. Build-time empty schema DB (additive only; never use --accept-data-loss)
ENV DATABASE_URL="file:/app/prisma/dev.db"
RUN npx prisma db push

# 3. Compile seed script for optional first-boot seeding
RUN npx esbuild prisma/seed.ts --bundle --platform=node --outfile=scripts/seed.js --external:@prisma/client
RUN cp scripts/seed.js prisma/seed.js

# 4. Build the Next.js project
RUN npm run build

# Runner Stage
FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL="file:/app/prisma/dev.db"

# Security: run as non-root
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Public assets
COPY --from=builder /app/public ./public

# Standalone output
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Prisma artifacts (keep backup copy of schema outside /app/prisma volume mount)
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/prisma/schema.prisma ./prisma-schema/schema.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/prisma ./node_modules/prisma

# Scripts
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
RUN chmod +x ./scripts/start.sh

# Create public uploads and PRIVATE storage (outside public/) with proper ownership
USER root
RUN mkdir -p /app/public/uploads /app/storage/private/receipts /app/storage/private/applications \
    && chown -R nextjs:nodejs /app/prisma /app/public /app/storage /app/node_modules
USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["sh", "./scripts/start.sh"]
