// Auth service: register / login / logout / session resolution
// (docs/06_API_SPEC.md §3, docs/14_SECURITY.md §1, §2).
import { ApiError, ERROR_CODES, loginSchema, registerSchema } from '@ticketrush/shared';
import type { users } from '@ticketrush/db';
import { config, SESSION_CACHE_TTL_SECONDS, SESSION_TTL_SECONDS } from '../../config.js';
import {
  dummyVerify,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../../lib/crypto.js';
import { redis } from '../../lib/redis.js';
import {
  extendSession,
  findActiveUserByEmail,
  findSessionWithUser,
  insertSession,
  insertUserWithPreferences,
  revokeSession,
} from './auth.repository.js';

type User = typeof users.$inferSelect;

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: User['role'];
  createdAt: Date;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    createdAt: user.createdAt,
  };
}

export interface AuthResult {
  user: PublicUser;
  rawToken: string;
  expiresAt: Date;
}

function sessionExpiry(): Date {
  return new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
}

function cacheKey(tokenHash: string): string {
  return `sess:${tokenHash}`;
}

interface SessionCacheEntry {
  userId: string;
  sessionId: string;
  role: User['role'];
  email: string;
  fullName: string;
  createdAt: string;
  expiresAt: string;
}

export async function register(
  input: unknown,
  meta: { ip?: string; userAgent?: string },
): Promise<AuthResult> {
  const { email, fullName, password } = registerSchema.parse(input);

  const existing = await findActiveUserByEmail(email);
  if (existing) {
    throw new ApiError(409, ERROR_CODES.EMAIL_ALREADY_REGISTERED, 'Email already registered');
  }

  const passwordHash = await hashPassword(password);
  const user = await insertUserWithPreferences({ email, fullName, passwordHash });

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = sessionExpiry();
  await insertSession({
    userId: user.id,
    tokenHash,
    ipAddress: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
    expiresAt,
  });

  const entry: SessionCacheEntry = {
    userId: user.id,
    sessionId: tokenHash,
    role: user.role,
    email: user.email,
    fullName: user.fullName,
    createdAt: user.createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
  await redis
    .set(cacheKey(tokenHash), JSON.stringify(entry), 'EX', SESSION_CACHE_TTL_SECONDS)
    .catch(() => undefined);

  return { user: toPublicUser(user), rawToken, expiresAt };
}

export async function login(
  input: unknown,
  meta: { ip?: string; userAgent?: string },
): Promise<AuthResult> {
  const { email, password } = loginSchema.parse(input);

  const user = await findActiveUserByEmail(email);
  if (!user) {
    await dummyVerify();
    throw new ApiError(401, ERROR_CODES.INVALID_CREDENTIALS, 'Invalid email or password');
  }
  if (!user.isActive) {
    throw new ApiError(403, ERROR_CODES.ACCOUNT_INACTIVE, 'Account is deactivated');
  }

  const ok = await verifyPassword(user.passwordHash, password);
  if (!ok) {
    throw new ApiError(401, ERROR_CODES.INVALID_CREDENTIALS, 'Invalid email or password');
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = sessionExpiry();
  const session = await insertSession({
    userId: user.id,
    tokenHash,
    ipAddress: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
    expiresAt,
  });

  const entry: SessionCacheEntry = {
    userId: user.id,
    sessionId: session.id,
    role: user.role,
    email: user.email,
    fullName: user.fullName,
    createdAt: user.createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
  await redis
    .set(cacheKey(tokenHash), JSON.stringify(entry), 'EX', SESSION_CACHE_TTL_SECONDS)
    .catch(() => undefined);

  return { user: toPublicUser(user), rawToken, expiresAt };
}

export async function logout(rawToken: string): Promise<void> {
  const tokenHash = hashSessionToken(rawToken);
  await revokeSession(tokenHash);
  await redis.del(cacheKey(tokenHash)).catch(() => undefined);
}

export interface ResolvedSession {
  user: NonNullable<Awaited<ReturnType<typeof findSessionWithUser>>>['user'];
  sessionId: string;
  sessionExpiresAt: Date;
  /** True when the sliding window extended the session in Postgres. */
  extended: boolean;
}

/** Resolve raw cookie token to an active session; extends when < 24h remain. */
export async function resolveSession(rawToken: string): Promise<ResolvedSession | null> {
  const tokenHash = hashSessionToken(rawToken);

  const cached = await redis.get(cacheKey(tokenHash)).catch(() => null);
  if (cached) {
    const entry = JSON.parse(cached) as SessionCacheEntry;
    const expiresAt = new Date(entry.expiresAt);
    if (expiresAt.getTime() <= Date.now()) return null;
    const extended = await maybeExtend(tokenHash, expiresAt);
    return {
      user: {
        id: entry.userId,
        email: entry.email,
        fullName: entry.fullName,
        role: entry.role,
        passwordHash: '',
        isActive: true,
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(0),
        deletedAt: null,
      },
      sessionId: entry.sessionId,
      sessionExpiresAt: extended ? sessionExpiry() : expiresAt,
      extended,
    };
  }

  const row = await findSessionWithUser(tokenHash);
  if (!row) return null;
  const { session, user } = row;
  if (!user.isActive || session.expiresAt.getTime() <= Date.now()) return null;

  const extended = await maybeExtend(tokenHash, session.expiresAt);

  const entry: SessionCacheEntry = {
    userId: user.id,
    sessionId: session.id,
    role: user.role,
    email: user.email,
    fullName: user.fullName,
    createdAt: user.createdAt.toISOString(),
    expiresAt: (extended ? sessionExpiry() : session.expiresAt).toISOString(),
  };
  await redis
    .set(cacheKey(tokenHash), JSON.stringify(entry), 'EX', SESSION_CACHE_TTL_SECONDS)
    .catch(() => undefined);

  return { user, sessionId: session.id, sessionExpiresAt: extended ? sessionExpiry() : session.expiresAt, extended };
}

/** Sliding expiration: extend to a fresh TTL when less than 24h remains. */
async function maybeExtend(tokenHash: string, expiresAt: Date): Promise<boolean> {
  const remaining = expiresAt.getTime() - Date.now();
  if (remaining >= config.session.slidingThresholdMs) return false;
  const newExpiry = sessionExpiry();
  await extendSession(tokenHash, newExpiry);
  return true;
}
