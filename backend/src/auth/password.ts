import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Fixed, bounded work factors prevent hostile stored parameters exhausting memory.
const prefix = 'scrypt$131072$8$1$';
const format = /^scrypt\$131072\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const dummyHash = `${prefix}${'0'.repeat(32)}$${'0'.repeat(128)}`;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** For explicit account provisioning only; never assign a default seed password. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 1 || password.length > 1024) throw new Error('Invalid password length.');
  const salt = randomBytes(16);
  return `${prefix}${salt.toString('hex')}$${(await derive(password, salt)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: unknown): Promise<boolean> {
  const parsed = typeof stored === 'string' && stored.length === dummyHash.length ? format.exec(stored) : null;
  const match = parsed ?? format.exec(dummyHash)!;
  const actual = await derive(password, Buffer.from(match[1], 'hex'));
  const equal = timingSafeEqual(actual, Buffer.from(match[2], 'hex'));
  return parsed !== null && equal;
}
