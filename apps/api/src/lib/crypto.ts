// Security helpers: session token generation + Argon2id password hashing
// (docs/14_SECURITY.md §1, §2; ADR-009).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify, Algorithm } from '@node-rs/argon2';
import { config } from '../config.js';

/** 256-bit opaque session token, hex-encoded (64 chars). */
export function generateSessionToken(): string {
  return randomBytes(32).toString('hex');
}

/** Only SHA-256(rawToken) is ever stored or logged-keyed. */
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** Constant-time hex string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

const argon2Options = {
  algorithm: 2, // Algorithm.Argon2id
  memoryCost: config.argon2.memoryCost,
  timeCost: config.argon2.timeCost,
  parallelism: config.argon2.parallelism,
} as const;

export function hashPassword(plain: string): Promise<string> {
  return argon2Hash(plain, argon2Options);
}

export function verifyPassword(hashValue: string, plain: string): Promise<boolean> {
  return argon2Verify(hashValue, plain);
}

// Dummy hash used to equalize login timing when the email is unknown
// (docs/14_SECURITY.md §2 timing attack prevention).
const DUMMY_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$BZcetx4TkkIwAp4iOEXt3Q$tTLt+dwGm0DR4VumztcMJxtPgDVyicYCi0Tg2RsM/Zw';

export async function dummyVerify(): Promise<void> {
  try {
    await argon2Verify(DUMMY_HASH, 'timing-equalizer');
  } catch {
    // Swallow: the point is burning comparable CPU time, not the result.
  }
}
