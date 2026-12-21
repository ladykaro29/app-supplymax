#!/bin/sh

echo "=== SupplyMax Production Startup ==="

export DATABASE_URL="${DATABASE_URL:-file:/app/prisma/dev.db}"

# Defensively remove leaked env files if any exist in the container image
for f in /app/.env /app/.env.production /app/.env.development /app/.env.local; do
  if [ -f "$f" ]; then
    echo "[STARTUP] Removing leaked env file: $f"
    rm -f "$f" || true
  fi
done

echo "Working directory: $(pwd)"
echo "Target DB: $DATABASE_URL"

# Ensure data and private storage directories exist
mkdir -p /app/prisma /app/public/uploads /app/storage/private/receipts /app/storage/private/applications || true

# Note: Additive schema updates (Session, AuditLog, Order.paymentProofUrl) are also
# created idempotently by src/lib/dbInit.ts without ever using --accept-data-loss.
if [ -f ./scripts/seed.js ] && [ "${RUN_SEED_ON_BOOT:-false}" = "true" ]; then
  echo "Running compiled seed script (RUN_SEED_ON_BOOT=true)..."
  node ./scripts/seed.js || true
fi

# Optional bootstrap admin ONLY when explicitly provided via environment variables
# and NO Admin account exists yet. Passwords are NEVER hardcoded in scripts.
if [ -n "${BOOTSTRAP_ADMIN_EMAIL:-}" ] && [ -n "${BOOTSTRAP_ADMIN_PASSWORD:-}" ]; then
  node -e "
const crypto = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
(async () => {
  const p = new PrismaClient();
  try {
    const existingAdmin = await p.user.findFirst({ where: { role_id: 'Admin' } });
    if (!existingAdmin) {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = await new Promise((res, rej) =>
        crypto.scrypt(process.env.BOOTSTRAP_ADMIN_PASSWORD, Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1, maxmem: 64*1024*1024 }, (e, k) => e ? rej(e) : res(k))
      );
      const hash = 'scrypt\$16384\$8\$1\$' + salt + '\$' + derived.toString('hex');
      await p.user.upsert({
        where: { email: process.env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase().trim() },
        update: {},
        create: {
          name: 'Admin Supplymax',
          email: process.env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase().trim(),
          password: hash,
          role_id: 'Admin',
          status: 'Active'
        }
      });
      console.log('[STARTUP] Bootstrap admin account initialized.');
    }
  } catch (e) {
    console.warn('[STARTUP] Bootstrap admin notice:', e ? e.message : e);
  } finally {
    await p.\$disconnect();
  }
})();
" || true
fi

echo "Starting Next.js server on port ${PORT:-3000}..."
exec node server.js
