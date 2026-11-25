// Postgres connection + Drizzle client. Single shared instance via globalThis in dev.

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export interface DbConfig {
  connectionString: string;
  max?: number;
}

function resolveConfig(): DbConfig {
  const connectionString =
    process.env.DATABASE_URL ?? 'postgresql://ticketrush:ticketrush@localhost:5433/ticketrush';
  return { connectionString, max: Number(process.env.PG_POOL_MAX ?? 10) };
}

const globalForDb = globalThis as typeof globalThis & {
  __ticketrushPool?: Pool;
};

export function createPool(config: DbConfig = resolveConfig()): Pool {
  return new Pool({
    connectionString: config.connectionString,
    max: config.max,
  });
}

export function createDb(pool: Pool) {
  return drizzle(pool, { schema });
}

export const pool: Pool = globalForDb.__ticketrushPool ?? createPool();
globalForDb.__ticketrushPool = pool;

export const db = createDb(pool);
export { schema };
export type Database = typeof db;
