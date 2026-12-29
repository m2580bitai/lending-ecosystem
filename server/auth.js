import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const kdf = promisify(scrypt), N = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashPassword(pw) { const salt = randomBytes(16); return `s1$${salt.toString('base64')}$${(await kdf(pw, salt, 32, N)).toString('base64')}`; }
const DUMMY = await hashPassword(randomBytes(12).toString('hex'));
export async function verifyPassword(pw, stored) { const [, salt, key] = (stored || DUMMY).split('$'), got = await kdf(String(pw), Buffer.from(salt, 'base64'), 32, N); return timingSafeEqual(got, Buffer.from(key, 'base64')) && !!stored; }
export const tempPassword = () => randomBytes(9).toString('base64url');
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = t => createHash('sha256').update(t).digest('hex');
export const hooks = { hash: hashPassword, tempPassword };
