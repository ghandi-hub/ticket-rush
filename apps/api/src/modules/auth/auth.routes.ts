// Auth routes (docs/06_API_SPEC.md §3).
import type { FastifyInstance } from 'fastify';
import { config } from '../../config.js';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth } from './auth.middleware.js';
import { login, logout, register, toPublicUser } from './auth.service.js';
import {
  loginBodyJsonSchema,
  registerBodyJsonSchema,
  userJsonSchema,
} from './auth.schema.js';

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
  secure: config.isProduction,
  maxAge: config.session.ttlDays * 24 * 60 * 60,
};

const rlMax = (base: number) => (process.env.LOAD_TEST_MODE === 'true' ? base * 10_000 : base);

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/auth/register',
    {
      schema: {
        body: registerBodyJsonSchema,
        response: { 201: { type: 'object', properties: { user: userJsonSchema } } },
      },
      config: { rateLimit: { max: rlMax(10), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const result = await register(req.body, {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      void reply
        .status(201)
        .setCookie(config.session.cookieName, result.rawToken, {
          ...cookieOptions,
          expires: result.expiresAt,
        });
      return sendSuccess(reply, { user: result.user });
    },
  );

  app.post(
    '/auth/login',
    {
      schema: {
        body: loginBodyJsonSchema,
        response: { 200: { type: 'object', properties: { user: userJsonSchema } } },
      },
      config: { rateLimit: { max: rlMax(10), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const result = await login(req.body, {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      void reply
        .status(200)
        .setCookie(config.session.cookieName, result.rawToken, {
          ...cookieOptions,
          expires: result.expiresAt,
        });
      return sendSuccess(reply, { user: result.user });
    },
  );

  app.post(
    '/auth/logout',
    { preHandler: requireAuth, schema: { response: { 200: { type: 'object', properties: { loggedOut: { type: 'boolean' } } } } } },
    async (req, reply) => {
      const rawToken = req.cookies[config.session.cookieName] as string;
      await logout(rawToken);
      void reply.clearCookie(config.session.cookieName, { path: '/' });
      return sendSuccess(reply, { loggedOut: true });
    },
  );

  app.get(
    '/auth/me',
    {
      preHandler: requireAuth,
      schema: { response: { 200: { type: 'object', properties: { user: userJsonSchema } } } },
    },
    async (req, reply) => {
      if (!req.user) {
        throw new Error('unreachable: requireAuth guarantees req.user');
      }
      return sendSuccess(reply, { user: toPublicUserShape(req.user) });
    },
  );
}

function toPublicUserShape(user: {
  id: string;
  email: string;
  fullName: string;
  role: string;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    createdAt: user.createdAt,
  };
}
