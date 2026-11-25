// Seed data for k6 load tests (docs/16 §2).
//
// Creates one load-test event (1000 SEATED seats + 2000 GENERAL_ADMISSION
// tickets) plus N load-test users, and writes the artifact the k6 scripts
// consume: tests/load/reports/seed.json
//
// Run against a stack with LOAD_TEST_MODE=true so auth is not rate limited:
//   pnpm tsx tests/load/seed-loadtest.ts 100
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.TEST_API_BASE ?? 'http://localhost:4000/api/v1';
const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = resolve(HERE, 'reports');

const PASSWORD = 'LoadPass123!';
const USER_COUNT = Number(process.argv[2] ?? 100);
const SEATED_COUNT = 1000;
const GA_COUNT = 2000;
const SEATS_PER_ROW = 250;

function fail(msg: string): never {
  console.error(`seed-loadtest: ${msg}`);
  process.exit(1);
}

interface CallInit {
  method?: string;
  body?: unknown;
  cookie?: string;
  headers?: Record<string, string>;
}

async function call(path: string, init: CallInit = {}) {
  const headers: Record<string, string> = { 'x-requested-with': 'TicketRush', ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, setCookie: res.headers.getSetCookie?.() ?? [] };
}

function sessionCookie(setCookie: string[]): string {
  const pair = setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith('tr_session='));
  if (!pair) fail(`no tr_session cookie (got ${JSON.stringify(setCookie)})`);
  return pair;
}

async function login(email: string, password: string): Promise<string> {
  const res = await call('/auth/login', { method: 'POST', body: { email, password } });
  if (res.status !== 200) fail(`login ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return sessionCookie(res.setCookie);
}

async function main() {
  const adminCookie = await login('admin@ticketrush.local', 'AdminPass123!');

  const slug = `load-${randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const created = await call('/admin/events', {
    method: 'POST',
    cookie: adminCookie,
    headers: { 'Idempotency-Key': `seed-event-${slug}` },
    body: {
      slug,
      title: `Load Test ${slug}`,
      description: 'Event uji beban (docs/16).',
      venueName: 'Load Arena',
      venueAddress: 'Jl. Load No. 1',
      eventStartAt: new Date(now + 7 * 86_400_000).toISOString(),
      eventEndAt: new Date(now + 8 * 86_400_000).toISOString(),
      queueOpenAt: new Date(now - 60_000).toISOString(),
      saleStartAt: new Date(now - 30_000).toISOString(),
      saleEndAt: new Date(now + 6 * 86_400_000).toISOString(),
      waitingRoomEnabled: true,
      admissionRatePerMinute: 300,
      maxActiveAdmissions: 150,
      maxTicketsPerUser: 4,
    },
  });
  if (created.status !== 201) fail(`create event failed: ${created.status} ${JSON.stringify(created.body)}`);
  const eventId: string = created.body.data.event.id;

  const seatedCategory = await call(`/admin/events/${eventId}/categories`, {
    method: 'POST',
    cookie: adminCookie,
    body: {
      name: 'VIP Seated',
      description: 'Kursi bernomor',
      seatingType: 'SEATED',
      priceAmount: 500_000,
      totalQuantity: SEATED_COUNT,
      maxPerUser: 4,
      sortOrder: 0,
    },
  });
  if (seatedCategory.status !== 201) {
    fail(`seated category failed: ${seatedCategory.status} ${JSON.stringify(seatedCategory.body)}`);
  }
  const seatedCategoryId: string = seatedCategory.body.data.category.id;

  const gaCategory = await call(`/admin/events/${eventId}/categories`, {
    method: 'POST',
    cookie: adminCookie,
    body: {
      name: 'General Admission',
      description: 'Berdiri',
      seatingType: 'GENERAL_ADMISSION',
      priceAmount: 150_000,
      totalQuantity: GA_COUNT,
      maxPerUser: 4,
      sortOrder: 1,
    },
  });
  if (gaCategory.status !== 201) fail(`ga category failed: ${gaCategory.status} ${JSON.stringify(gaCategory.body)}`);
  const gaCategoryId: string = gaCategory.body.data.category.id;

  const rows = ['A', 'B', 'C', 'D'];
  const bulk = await call(`/admin/events/${eventId}/seats/bulk`, {
    method: 'POST',
    cookie: adminCookie,
    body: { categoryId: seatedCategoryId, section: 'VIP', rows, seatsPerRow: SEATS_PER_ROW },
  });
  if (bulk.status !== 201) fail(`bulk seats failed: ${bulk.status} ${JSON.stringify(bulk.body)}`);

  for (const status of ['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE']) {
    const tr = await call(`/admin/events/${eventId}/status`, {
      method: 'POST',
      cookie: adminCookie,
      body: { status },
    });
    if (tr.status !== 200) fail(`transition ${status} failed: ${tr.status} ${JSON.stringify(tr.body)}`);
  }

  const seated = await call(`/events/${eventId}/seats?categoryId=${seatedCategoryId}`, { cookie: adminCookie });
  if (seated.status !== 200) fail(`seat listing failed: ${seated.status} ${JSON.stringify(seated.body)}`);

  const users: { email: string; password: string; cookie: string }[] = [];
  // Fresh users per seed run: a reused account would hit maxTicketsPerUser on
  // the second run and turn legitimate purchases into 422s.
  const runTag = Date.now().toString(36);
  for (let i = 1; i <= USER_COUNT; i++) {
    const email = `load_${runTag}_${String(i).padStart(5, '0')}@test.local`;
    const reg = await call('/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, fullName: `Load User ${i}` },
    });
    let cookie: string;
    if (reg.status === 201) cookie = sessionCookie(reg.setCookie);
    else if (reg.status === 409) cookie = await login(email, PASSWORD);
    else fail(`register ${email} failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    users.push({ email, password: PASSWORD, cookie });
  }

  mkdirSync(REPORT_DIR, { recursive: true });
  const out = resolve(REPORT_DIR, 'seed.json');
  writeFileSync(
    out,
    JSON.stringify(
      {
        eventId,
        slug,
        seatedCategoryId,
        gaCategoryId,
        seats: {
          seated: (seated.body.data.seats ?? []).map((s: { id: string }) => s.id),
          ga: [],
        },
        users,
      },
      null,
      2,
    ),
  );
  console.log(
    `seed-loadtest: ${out}\n  event=${slug} (${eventId})\n  seated=${seated.body.data.seats?.length ?? 0} users=${users.length}`,
  );
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
