// Cookie parsing for the opaque session cookie (docs/14_SECURITY.md §1).
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';

export async function registerCookie(app: FastifyInstance): Promise<void> {
  await app.register(cookie, {
    secret: process.env.COOKIE_SECRET,
  });
}
