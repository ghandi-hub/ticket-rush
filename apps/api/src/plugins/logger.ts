// Pino logger + redaction (docs/14_SECURITY.md §7, docs/17_OBSERVABILITY.md).
import type { FastifyInstance } from 'fastify';

const redactPaths = [
  'req.headers.cookie',
  "req.headers['x-admission-token']",
  'req.body.password',
  '*.token',
  '*.passwordHash',
  '*.password',
];

export function loggerOptions() {
  return {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: { paths: redactPaths, censor: '[REDACTED]' },
    ...(process.env.NODE_ENV !== 'production'
      ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss.l' } } }
      : {}),
  };
}

export function registerLogger(app: FastifyInstance): void {
  // Logger instance itself is passed to Fastify at construction (see index.ts);
  // this hook guarantees requestId is present on every log line.
  app.addHook('onRequest', async (req) => {
    void req.log.info({ req }, 'incoming request');
  });
}
