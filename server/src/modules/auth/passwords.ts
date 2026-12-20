import { hash, verify } from '@node-rs/argon2';

/**
 * Password hashing with Argon2id (DEC-17, FR-02), at the parameters OWASP
 * recommends: 19 MiB of memory, 2 passes, 1 lane. Each hash has its own random
 * salt. The library's default algorithm is Argon2id (checked by a test).
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

let dummyHash: Promise<string> | null = null;

/**
 * Checks a password. When there is no such user, a dummy hash is checked
 * anyway, so the answer takes about as long and does not reveal whether the
 * email is registered.
 */
export async function verifyPassword(stored: string | null, password: string): Promise<boolean> {
  const target = stored ?? (await (dummyHash ??= hashPassword('not-a-real-password-0000')));
  const ok = await verify(target, password).catch(() => false);
  return stored !== null && ok;
}
