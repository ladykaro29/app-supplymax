import prisma from '@/lib/prisma';

let schemaChecked = false;

export function resetSchemaCheckCache() {
  schemaChecked = false;
}

/**
 * Ensures all SQLite tables have the latest additive columns/tables defined in schema.prisma.
 * Prevents "Unknown argument" or "table has no column named ..." errors without using
 * destructive operations like --accept-data-loss.
 */
export async function ensureDatabaseSchema() {
  if (schemaChecked) return;
  try {
    // 1. Check User table columns
    const userCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `PRAGMA table_info("User");`
    );
    if (Array.isArray(userCols) && userCols.length > 0) {
      const existing = new Set(userCols.map((c) => c.name));
      const requiredUserCols: Array<[string, string]> = [
        ['role_id', "TEXT NOT NULL DEFAULT 'User'"],
        ['level', "TEXT DEFAULT 'Bronce'"],
        ['sub_level', 'TEXT'],
        ['status', "TEXT NOT NULL DEFAULT 'Active'"],
        ['tokens', 'REAL NOT NULL DEFAULT 0'],
        ['affiliate_code', 'TEXT'],
        ['coach_tier', 'INTEGER'],
        ['is_featured', 'BOOLEAN DEFAULT 0'],
        ['image', 'TEXT'],
        ['phone', 'TEXT'],
        ['idNumber', 'TEXT'],
        ['newsletter', 'BOOLEAN NOT NULL DEFAULT 1'],
      ];
      for (const [col, def] of requiredUserCols) {
        if (!existing.has(col)) {
          try {
            await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN "${col}" ${def};`);
          } catch (e) {
            console.warn(`[DB-INIT] Could not add User.${col}:`, e);
          }
        }
      }

      // Migrate legacy column values when upgrading an older persistent SQLite volume
      if (existing.has('role')) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE "User" SET "role_id" = "role" WHERE "role" IS NOT NULL AND TRIM("role") != '' AND ("role_id" IS NULL OR "role_id" = 'User');`
          );
        } catch (e) {
          console.warn('[DB-INIT] Could not copy legacy User.role -> User.role_id:', e);
        }
      }
      if (existing.has('influencerCode')) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE "User" SET "affiliate_code" = "influencerCode" WHERE "affiliate_code" IS NULL AND "influencerCode" IS NOT NULL;`
          );
        } catch (e) {
          console.warn('[DB-INIT] Could not copy legacy User.influencerCode -> User.affiliate_code:', e);
        }
      }
    }

    // 2. Check Product table columns
    const prodCols = await prisma.$queryRawUnsafe<Array<{ name: string; type: string }>>(
      `PRAGMA table_info("Product");`
    );
    if (Array.isArray(prodCols) && prodCols.length > 0) {
      const existing = new Set(prodCols.map((c) => c.name));
      const durationCol = prodCols.find((c) => c.name === 'durationInDays');

      // Upgrade legacy Product.durationInDays from INTEGER to TEXT without losing data
      if (
        durationCol &&
        String(durationCol.type || '').toUpperCase().includes('INT') &&
        !existing.has('_legacy_durationInDays')
      ) {
        try {
          await prisma.$executeRawUnsafe(
            `ALTER TABLE "Product" RENAME COLUMN "durationInDays" TO "_legacy_durationInDays";`
          );
          await prisma.$executeRawUnsafe(
            `ALTER TABLE "Product" ADD COLUMN "durationInDays" TEXT;`
          );
          await prisma.$executeRawUnsafe(
            `UPDATE "Product" SET "durationInDays" = CAST("_legacy_durationInDays" AS TEXT) WHERE "_legacy_durationInDays" IS NOT NULL;`
          );
          existing.add('durationInDays');
          existing.add('_legacy_durationInDays');
        } catch (e) {
          console.warn('[DB-INIT] Could not convert Product.durationInDays INTEGER -> TEXT:', e);
        }
      }

      const requiredProdCols: Array<[string, string]> = [
        ['slug', 'TEXT'],
        ['goal', "TEXT DEFAULT ''"],
        ['purchasePrice', 'REAL'],
        ['images', 'TEXT'],
        ['portions', 'TEXT'],
        ['flavor', 'TEXT'],
        ['weight', 'TEXT'],
        ['sizes', 'TEXT'],
        ['durationInDays', 'TEXT'],
        ['isFeatured', 'BOOLEAN NOT NULL DEFAULT 0'],
        ['isOffer', 'BOOLEAN NOT NULL DEFAULT 0'],
        ['discount', 'REAL'],
        ['stock', 'INTEGER NOT NULL DEFAULT 10'],
        ['supplierName', 'TEXT'],
        ['purchaseType', "TEXT DEFAULT 'CONTADO'"],
        ['creditDueDate', 'TEXT'],
        ['creditDebt', 'REAL'],
        ['creditPaid', 'BOOLEAN DEFAULT 0'],
      ];
      for (const [col, def] of requiredProdCols) {
        if (!existing.has(col)) {
          try {
            await prisma.$executeRawUnsafe(`ALTER TABLE "Product" ADD COLUMN "${col}" ${def};`);
          } catch (e) {
            console.warn(`[DB-INIT] Could not add Product.${col}:`, e);
          }
        }
      }

      // Normalize NULL stock values on legacy Product tables
      try {
        await prisma.$executeRawUnsafe(`UPDATE "Product" SET "stock" = 10 WHERE "stock" IS NULL;`);
      } catch (e) {
        console.warn('[DB-INIT] Could not normalize Product.stock:', e);
      }
    }

    // 3. Check Order table columns
    const orderCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `PRAGMA table_info("Order");`
    );
    if (Array.isArray(orderCols) && orderCols.length > 0) {
      const existing = new Set(orderCols.map((c) => c.name));
      const requiredOrderCols: Array<[string, string]> = [
        ['totalVes', 'REAL'],
        ['bcvRate', 'REAL'],
        ['customerName', 'TEXT'],
        ['customerIdNumber', 'TEXT'],
        ['customerPhone', 'TEXT'],
        ['customerEmail', 'TEXT'],
        ['status', "TEXT NOT NULL DEFAULT 'PENDIENTE'"],
        ['referralCode', 'TEXT'],
        ['agency', 'TEXT'],
        ['paymentRef', 'TEXT'],
        ['paymentProofUrl', 'TEXT'],
      ];
      for (const [col, def] of requiredOrderCols) {
        if (!existing.has(col)) {
          try {
            await prisma.$executeRawUnsafe(`ALTER TABLE "Order" ADD COLUMN "${col}" ${def};`);
          } catch (e) {
            console.warn(`[DB-INIT] Could not add Order.${col}:`, e);
          }
        }
      }
    }

    // 4. Ensure security & audit tables exist (idempotent, additive)
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Session" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tokenHash" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "expiresAt" DATETIME NOT NULL,
        "revokedAt" DATETIME,
        "ipAddress" TEXT,
        "userAgent" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Session_tokenHash_key" ON "Session"("tokenHash");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Session_userId_idx" ON "Session"("userId");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Session_expiresAt_idx" ON "Session"("expiresAt");`
    );

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "AuditLog" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "actorId" TEXT,
        "actorEmail" TEXT,
        "actorRole" TEXT,
        "action" TEXT NOT NULL,
        "resource" TEXT NOT NULL,
        "resourceId" TEXT,
        "details" TEXT,
        "ipAddress" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "AuditLog_action_idx" ON "AuditLog"("action");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");`
    );

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "VerificationToken" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "email" TEXT NOT NULL,
        "token" TEXT NOT NULL,
        "expires" DATETIME NOT NULL,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "VerificationToken_token_key" ON "VerificationToken"("token");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "VerificationToken_email_token_key" ON "VerificationToken"("email", "token");`
    );

    // 5. Ensure tables missing from initial legacy migration (20260316213814_init) exist
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Setting" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "key" TEXT NOT NULL,
        "value" TEXT NOT NULL
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Setting_key_key" ON "Setting"("key");`
    );

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Coupon" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "code" TEXT NOT NULL,
        "discount" REAL NOT NULL,
        "type" TEXT NOT NULL DEFAULT 'PERCENT',
        "isActive" BOOLEAN NOT NULL DEFAULT 1,
        "expiresAt" DATETIME
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Coupon_code_key" ON "Coupon"("code");`
    );

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Review" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "productId" INTEGER NOT NULL,
        "rating" INTEGER NOT NULL DEFAULT 5,
        "comment" TEXT,
        "isVerified" BOOLEAN NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Review_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "Review_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
    `);

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Application" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "type" TEXT NOT NULL,
        "firstName" TEXT NOT NULL,
        "lastName" TEXT NOT NULL,
        "email" TEXT NOT NULL,
        "phone" TEXT NOT NULL,
        "instagram" TEXT NOT NULL,
        "tiktok" TEXT,
        "degrees" TEXT,
        "affiliatesCount" INTEGER,
        "status" TEXT NOT NULL DEFAULT 'PENDIENTE',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL
      );
    `);

    schemaChecked = true;
  } catch (err) {
    console.warn('[DB-INIT] Schema inspection warning:', err);
  }
}

/**
 * Sanitizes any object before passing to NextResponse.json() so BigInt, Date, NaN,
 * or undefined values never throw "TypeError: Value is not JSON serializable" in Node 20+.
 */
export function sanitizeJsonPayload<T = any>(obj: T): T {
  if (obj === undefined || obj === null) {
    return {} as T;
  }
  return JSON.parse(
    JSON.stringify(obj, (_key, value) => {
      if (typeof value === 'bigint') return Number(value);
      if (typeof value === 'number' && !Number.isFinite(value)) return 0;
      return value;
    })
  );
}
