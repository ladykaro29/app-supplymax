import crypto from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

function deriveScrypt(
  password: string,
  saltHex: string,
  N: number,
  r: number,
  p: number,
  keylen: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const salt = Buffer.from(saltHex, 'hex');
    crypto.scrypt(
      password,
      salt,
      keylen,
      { N, r, p, maxmem: 64 * 1024 * 1024 },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

export function isPasswordHashed(stored: string | null | undefined): boolean {
  if (!stored || typeof stored !== 'string') return false;
  return stored.startsWith('scrypt$');
}

export async function hashPassword(plain: string): Promise<string> {
  const saltHex = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = await deriveScrypt(plain, saltHex, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEYLEN);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Burn comparable time even on length mismatch
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function verifyPassword(
  plain: string,
  stored: string | null | undefined
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!plain || !stored || typeof stored !== 'string') {
    return { valid: false, needsRehash: false };
  }

  if (isPasswordHashed(stored)) {
    const parts = stored.split('$');
    if (parts.length !== 6) return { valid: false, needsRehash: false };

    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const saltHex = parts[4];
    const expectedHex = parts[5];

    if (
      !Number.isInteger(N) ||
      !Number.isInteger(r) ||
      !Number.isInteger(p) ||
      N <= 0 ||
      r <= 0 ||
      p <= 0 ||
      !/^[0-9a-f]+$/i.test(saltHex) ||
      !/^[0-9a-f]+$/i.test(expectedHex)
    ) {
      return { valid: false, needsRehash: false };
    }

    const expectedBuf = Buffer.from(expectedHex, 'hex');
    try {
      const derivedBuf = await deriveScrypt(plain, saltHex, N, r, p, expectedBuf.length);
      const valid =
        derivedBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(derivedBuf, expectedBuf);
      const needsRehash = valid && (N < SCRYPT_N || r < SCRYPT_R || p < SCRYPT_P);
      return { valid, needsRehash };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // Legacy plaintext account support: transparent constant-time check + mandatory rehash on success
  const valid = constantTimeStringEqual(plain, stored);
  return { valid, needsRehash: valid };
}

export function validatePasswordStrength(plain: string): { valid: boolean; error?: string } {
  if (typeof plain !== 'string' || plain.length < 8) {
    return { valid: false, error: 'La contraseña debe tener al menos 8 caracteres.' };
  }
  if (plain.length > 128) {
    return { valid: false, error: 'La contraseña no puede superar los 128 caracteres.' };
  }
  if (!/[A-Za-z]/.test(plain) || !/[0-9]/.test(plain)) {
    return {
      valid: false,
      error: 'La contraseña debe incluir al menos una letra y un número.',
    };
  }
  return { valid: true };
}
