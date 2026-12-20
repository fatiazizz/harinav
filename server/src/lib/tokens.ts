import { createHash, randomBytes } from 'node:crypto';

/** A new random session token (256 bits), safe to put in a cookie. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * SHA-256 of a token. Only this hash is stored in the database, so a database
 * leak does not reveal usable cookies. A fast hash is fine here because the
 * token is random and long (unlike passwords, which use Argon2id).
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
