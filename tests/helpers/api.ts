// Shared helpers for integration/concurrency tests (docs/15 §1).
// Tests run against the live dev stack (PostgreSQL on :5433, API on :4000).
import { randomUUID } from 'node:crypto';

export const API_BASE = process.env.TEST_API_BASE ?? 'http://localhost:4000/api/v1';

export interface ApiResult<T = any> {
  status: number;
  body: T;
}

/** Minimal cookie jar: one session per test user. */
export class Session {
  readonly email: string;
  private cookies = new Map<string, string>();

  constructor(email: string) {
    this.email = email;
  }

  cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  captureCookies(res: Response): void {
    const raw = res.headers.getSetCookie?.() ?? [];
    for (const line of raw) {
      const [pair] = line.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
  }

  async fetch<T = any>(
    path: string,
    init: RequestInit = {},
  ): Promise<ApiResult<T>> {
    const headers = new Headers(init.headers);
    headers.set('x-requested-with', 'TicketRush');
    const cookie = this.cookieHeader();
    if (cookie) headers.set('cookie', cookie);
    const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
    this.captureCookies(res);
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // keep raw text
    }
    return { status: res.status, body: body as T };
  }

  async post<T = any>(path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.fetch<T>(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async patch<T = any>(path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.fetch<T>(path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async get<T = any>(path: string) {
    return this.fetch<T>(path, { method: 'GET' });
  }

  async del<T = any>(path: string) {
    return this.fetch<T>(path, { method: 'DELETE' });
  }
}

export async function ensureUser(email: string, password = 'UserPass123!'): Promise<Session> {
  const session = new Session(email);
  const login = await session.post('/auth/login', { email, password });
  if (login.status === 200) return session;
  const reg = await session.post('/auth/register', {
    email,
    fullName: 'Load Test User',
    password,
  });
  if (reg.status !== 201 && reg.status !== 200) {
    throw new Error(`cannot create ${email}: ${reg.status} ${JSON.stringify(reg.body)}`);
  }
  return session;
}

export async function loginAdmin(): Promise<Session> {
  const session = new Session('admin@ticketrush.local');
  const res = await session.post('/auth/login', {
    email: 'admin@ticketrush.local',
    password: process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!',
  });
  if (res.status !== 200) {
    throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return session;
}

export function idemKey(prefix = 'test'): string {
  return `${prefix}-${randomUUID()}`;
}

/**
 * Waits until the queue entry for a user is ADMITTED, returning the admission
 * token. Polls the status endpoint (same path the UI uses).
 */
export async function waitForAdmission(
  session: Session,
  eventId: string,
  timeoutMs = 60_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await session.get<{ data?: { admission?: { admissionToken?: string }; queueEntry?: { status?: string } } }>(
      `/events/${eventId}/queue/status`,
    );
    const token = res.body?.data?.admission?.admissionToken;
    if (token) return token;
    const status = res.body?.data?.queueEntry?.status;
    if (status === 'EXPIRED' || status === 'COMPLETED') {
      throw new Error(`queue entry ended in ${status}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('timed out waiting for admission');
}
