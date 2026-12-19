import { createHash, randomInt, timingSafeEqual } from 'crypto';

/** No 0/O, 1/I/L, so codes read cleanly off a bag. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function randomCode(len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

/** Bag code like "K7Q-2M4": the only thing printed on a bag. */
export function bagCode(): string {
  return `${randomCode(3)}-${randomCode(3)}`;
}

export function shareCode(): string {
  return randomCode(8);
}

export function digits(len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += randomInt(10).toString();
  return s;
}

export function hashSecret(value: string): string {
  const pepper = process.env.JWT_SECRET ?? 'dev';
  return createHash('sha256').update(`${pepper}:${value}`).digest('hex');
}

export function secretMatches(value: string, hash: string): boolean {
  const a = Buffer.from(hashSecret(value), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
