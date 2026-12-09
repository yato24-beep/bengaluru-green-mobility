import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const KEYLEN = 64;
const N = 16384;
const R = 8;
const P = 1;

/** Format: scrypt:N:r:p:saltHex:hashHex */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, KEYLEN)) as Buffer;
  return `scrypt:${N}:${R}:${P}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length === 6 && parts[0] === 'scrypt') {
    const salt = Buffer.from(parts[4]!, 'hex');
    const expected = Buffer.from(parts[5]!, 'hex');
    const derived = (await scrypt(password, salt, expected.length || KEYLEN)) as Buffer;
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  }
  // Plain secret comparison is still timing-safe; used only when an operator sets
  // ADMIN_PASSWORD in development.
  const a = Buffer.from(password);
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

let cachedAdminHash: string | null = null;
let hashing = false;

export async function adminPasswordHash(): Promise<string | null> {
  if (env.ADMIN_PASSWORD_HASH) return env.ADMIN_PASSWORD_HASH;
  if (!env.ADMIN_PASSWORD) return null;
  if (cachedAdminHash) return cachedAdminHash;
  if (!hashing) {
    hashing = true;
    cachedAdminHash = await hashPassword(env.ADMIN_PASSWORD);
    hashing = false;
  }
  return cachedAdminHash;
}

const secret = (() => {
  if (env.JWT_SECRET) return new TextEncoder().encode(env.JWT_SECRET);
  const generated = randomBytes(32);
  logger.warn('JWT_SECRET is not set: using a random per-process secret (tokens die on restart)');
  return new Uint8Array(generated);
})();

export interface AdminClaims {
  sub: string;
  exp: number;
}

export async function signAdminToken(username: string): Promise<{ token: string; expiresAt: string }> {
  const expiresAt = new Date(Date.now() + 8 * 3600_000);
  const token = await new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(username)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(secret);
  return { token, expiresAt: expiresAt.toISOString() };
}

export async function verifyAdminToken(token: string): Promise<AdminClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.role !== 'admin' || typeof payload.sub !== 'string') return null;
    return { sub: payload.sub, exp: Number(payload.exp ?? 0) };
  } catch {
    return null;
  }
}

export async function checkCredentials(username: string, password: string): Promise<boolean> {
  if (username !== env.ADMIN_USERNAME) return false;
  const hash = await adminPasswordHash();
  if (!hash) {
    logger.warn('No admin password configured: admin login is disabled');
    return false;
  }
  return verifyPassword(password, hash);
}

/** Login rate limit: 10 attempts per 15 minutes per IP, held in memory only. */
const attempts = new Map<string, number[]>();

export function loginAllowed(ip: string): boolean {
  const now = Date.now();
  const windowMs = 15 * 60_000;
  const list = (attempts.get(ip) ?? []).filter((time) => now - time < windowMs);
  attempts.set(ip, list);
  return list.length < 10;
}

export function recordLoginAttempt(ip: string): void {
  const list = attempts.get(ip) ?? [];
  list.push(Date.now());
  attempts.set(ip, list);
  if (attempts.size > 5000) attempts.clear();
}
