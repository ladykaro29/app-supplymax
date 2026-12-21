import { PrismaClient } from '@prisma/client';
import { hashPassword, isPasswordHashed } from '../src/lib/password';

/**
 * Safe batch migration for legacy plaintext passwords -> scrypt hashes.
 * Usage (after backing up the database!):
 *   DATABASE_URL="file:/path/to/db.db" npx tsx scripts/migrate_passwords.ts
 * Passwords are NEVER printed to stdout or logs.
 */
async function main() {
  const prisma = new PrismaClient();
  try {
    const users = await prisma.user.findMany({
      select: { id: true, email: true, password: true },
    });

    let migrated = 0;
    let alreadyHashed = 0;

    for (const user of users) {
      if (isPasswordHashed(user.password)) {
        alreadyHashed += 1;
        continue;
      }
      const hashed = await hashPassword(user.password);
      await prisma.user.update({
        where: { id: user.id },
        data: { password: hashed },
      });
      migrated += 1;
      console.log(`[MIGRATE] Password hashed for user id=${user.id}`);
    }

    console.log(
      `[MIGRATE] Done. total=${users.length}, migrated=${migrated}, alreadyHashed=${alreadyHashed}`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[MIGRATE ERROR]:', err instanceof Error ? err.message : err);
  process.exit(1);
});
