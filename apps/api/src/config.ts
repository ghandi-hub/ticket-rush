// Typed, validated env config (docs/14_SECURITY.md §7: secrets from .env only).

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.API_PORT ?? 4000),
  host: process.env.API_HOST ?? '0.0.0.0',
  databaseUrl: requireEnv(
    'DATABASE_URL',
    'postgresql://ticketrush:ticketrush@localhost:5433/ticketrush',
  ),
  redisUrl: requireEnv('REDIS_URL', 'redis://localhost:6379'),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:5173,http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  admission: {
    encryptionKey: requireEnv(
      'ADMISSION_ENCRYPTION_KEY',
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ),
  },
  ticketQrHmacKey: requireEnv('TICKET_QR_HMAC_KEY'),
  session: {
    cookieName: 'tr_session',
    ttlDays: Number(process.env.SESSION_TTL_DAYS ?? 7),
    // Sliding extension threshold (docs/14_SECURITY.md §1).
    slidingThresholdMs: 24 * 60 * 60 * 1000,
  },
  argon2: {
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  },
} as const;

export const SESSION_TTL_SECONDS = config.session.ttlDays * 24 * 60 * 60;
export const SESSION_CACHE_TTL_SECONDS = 300;
