/**
 * Prints an scrypt hash for ADMIN_PASSWORD_HASH.
 * Usage: npm run hash:password -- "your password"
 */
import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error('Usage: npm run hash:password -- "a password of at least 8 characters"');
  process.exit(2);
}

const salt = randomBytes(16);
const derived = await scrypt(password, salt, 64);
console.log(`scrypt:16384:8:1:${salt.toString('hex')}:${derived.toString('hex')}`);
console.log('\nSet this as ADMIN_PASSWORD_HASH (Render env or .env). Never commit the plain password.');
