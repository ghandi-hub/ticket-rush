// Redis client factory (cache only, BullMQ comes in M10).
import { Redis } from 'ioredis';
import { config } from '../config.js';

const globalForRedis = globalThis as typeof globalThis & {
  __ticketrushRedis?: Redis;
};

export function createRedis(url = config.redisUrl): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    lazyConnect: false,
  });
}

export const redis: Redis =
  globalForRedis.__ticketrushRedis ?? createRedis();
globalForRedis.__ticketrushRedis = redis;
