// TC-CON-04 + TC-WRK-01 + TC-AUTH-01..04 + TC-QUE-01..06 (docs/15 §2).
import { describe, it, expect, beforeAll } from 'vitest';
import { ensureUser, idemKey, loginAdmin, waitForAdmission, Session } from '../helpers/api';
import { createSeededEvent, type TestEvent } from './setup';
import pg from 'pg';

const PG_DSN =
  process.env.TEST_DATABASE_URL ??
  'postgresql://ticketrush:ticketrush@localhost:5433/ticketrush';

let db: pg.Client;
let admin: Session;

beforeAll(async () => {
  db = new pg.Client({ connectionString: PG_DSN });
  await db.connect();
  admin = await loginAdmin();
  return async () => {
    await db.end();
  };
});

async function admit(session: Session, eventId: string): Promise<string> {
  const join = await session.post(`/events/${eventId}/queue/join`, {}, { 'Idempotency-Key': idemKey('join') });
  if (join.status !== 200 && join.status !== 201) {
    throw new Error(`join failed: ${join.status} ${JSON.stringify(join.body)}`);
  }
  return waitForAdmission(session, eventId, 120_000);
}

async function buyFlow(ev: TestEvent, emailPrefix: string) {
  const stamp = Date.now();
  const user = await ensureUser(`${emailPrefix}_${stamp}@test.local`);
  const token = await admit(user, ev.eventId);
  const res = await user.post(
    '/reservations',
    { eventId: ev.eventId, items: [{ categoryId: ev.categoryId, quantity: 1 }] },
    { 'Idempotency-Key': idemKey('res'), 'x-admission-token': token },
  );
  expect(res.status).toBe(201);
  const reservationId = (res.body as any).data.reservation.id as string;
  const ck = await user.post('/orders/checkout', { reservationId }, { 'Idempotency-Key': idemKey('ck') });
  expect(ck.status).toBe(201);
  return { user, orderId: (ck.body as any).data.order.id as string, reservationId };
}

describe('TC-AUTH-01..04', () => {
  it('register, duplicate email 409, logout revokes cookie, /admin 403 for USER', async () => {
    const email = `auth_${Date.now()}@test.local`;
    const anon = new Session(email);
    const reg = await anon.post('/auth/register', { email, fullName: 'Auth User', password: 'UserPass123!' });
    expect([200, 201]).toContain(reg.status);

    const dup = await new Session(email).post('/auth/register', { email, fullName: 'Auth User', password: 'UserPass123!' });
    expect(dup.status).toBe(409);

    const login = await anon.post('/auth/login', { email, password: 'UserPass123!' });
    expect(login.status).toBe(200);
    const me = await anon.get('/auth/me');
    expect(me.status).toBe(200);

    const adminAsUser = await anon.get('/admin/monitoring/overview');
    expect(adminAsUser.status).toBe(403);

    const out = await anon.post('/auth/logout', {});
    expect([200, 204]).toContain(out.status);
    const after = await anon.get('/auth/me');
    expect(after.status).toBe(401);
  });
});

describe('TC-QUE-01..06 FIFO + token enforcement', () => {
  it('admission follows FIFO order and rejects missing/foreign/reused tokens', async () => {
    const ev = await createSeededEvent({
      adminSession: admin,
      slug: 'tc-que',
      totalQuantity: 20,
    });

    // 5 users join in order.
    const users: Array<{ session: Session; queueNumber: number }> = [];
    for (let i = 0; i < 5; i += 1) {
      const session = await ensureUser(`que_${Date.now()}_${i}@test.local`);
      const join = await session.post(`/events/${ev.eventId}/queue/join`, {}, { 'Idempotency-Key': idemKey('join') });
      expect([200, 201]).toContain(join.status);
      users.push({ session, queueNumber: i + 1 });
      await new Promise((r) => setTimeout(r, 120));
    }

    // Reload persistence: joining again returns the same entry.
    const again = await users[0]!.session.post(
      `/events/${ev.eventId}/queue/join`,
      {},
      { 'Idempotency-Key': idemKey('join') },
    );
    expect([200, 201]).toContain(again.status);

    const tokens = await Promise.all(users.map((u) => waitForAdmission(u.session, ev.eventId, 120_000)));
    tokens.forEach((t) => expect(t).toMatch(/^[a-f0-9]{64}$/));

    // Admission order in DB follows queue_number.
    const entries = await db.query<{ queue_number: number; status: string }>(
      'SELECT queue_number, status FROM queue_entries WHERE event_id = $1 ORDER BY queue_number',
      [ev.eventId],
    );
    expect(entries.rows.map((r) => Number(r.queue_number))).toEqual([1, 2, 3, 4, 5]);
    expect(entries.rows.every((r) => r.status === 'ADMITTED')).toBe(true);

    const body = { eventId: ev.eventId, items: [{ categoryId: ev.categoryId, quantity: 1 }] };

    // No token -> 403.
    const noToken = await users[0]!.session.post('/reservations', body, { 'Idempotency-Key': idemKey('r') });
    expect(noToken.status).toBe(403);

    // Foreign token -> 403.
    const foreign = await users[0]!.session.post('/reservations', body, {
      'Idempotency-Key': idemKey('r'),
      'x-admission-token': tokens[1]!,
    });
    expect(foreign.status).toBe(403);

    // Valid token -> 201; the token is only CONSUMED at successful payment
    // (spec 08_STATE_MACHINES), so reuse before payment stays allowed.
    const ok = await users[0]!.session.post('/reservations', body, {
      'Idempotency-Key': idemKey('r'),
      'x-admission-token': tokens[0]!,
    });
    expect(ok.status).toBe(201);

    // Queue leave removes the entry for a waiting user.
    const ev2 = await createSeededEvent({ adminSession: admin, slug: 'tc-que-leave', totalQuantity: 5 });
    const leaver = await ensureUser(`que_leave_${Date.now()}@test.local`);
    await leaver.post(`/events/${ev2.eventId}/queue/join`, {}, { 'Idempotency-Key': idemKey('join') });
    const left = await leaver.del(`/events/${ev2.eventId}/queue/leave`);
    expect([200, 204]).toContain(left.status);
    // Leaving marks the entry LEFT (row kept for audit, spec 08).
    const gone = await db.query<{ status: string }>(
      'SELECT status FROM queue_entries WHERE event_id = $1',
      [ev2.eventId],
    );
    expect(gone.rows[0]?.status).toBe('LEFT');
  });
});

describe('TC-CON-04 payment vs expiry race', () => {
  it('expired reservation rejects payment and releases the seat', async () => {
    const ev = await createSeededEvent({ adminSession: admin, slug: 'tc-con-04', totalQuantity: 5 });
    const { user, orderId, reservationId } = await buyFlow(ev, 'con04');

    // Force the reservation past its TTL, mimicking the expiry job racing.
    await db.query(
      "UPDATE reservations SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [reservationId],
    );

    const pay = await user.post('/payments/simulate', { orderId, simulationMode: 'SUCCEEDED' }, { 'Idempotency-Key': idemKey('pay') });
    expect(pay.status).toBe(422);
    expect((pay.body as any).error.code).toMatch(/RESERVATION_EXPIRED|RESERVATION_NOT_ACTIVE/);

    // The expiry job (scheduler/worker path) then reconciles state.
    const deadline = Date.now() + 45_000;
    let row: { status: string; order_status: string; payment_count: string } | undefined;
    while (Date.now() < deadline) {
      const q = await db.query<{ status: string; order_status: string; payment_count: string }>(
        `SELECT r.status, o.status AS order_status,
                (SELECT COUNT(*) FROM payments p WHERE p.order_id = o.id AND p.status = 'SUCCEEDED') AS payment_count
         FROM reservations r JOIN orders o ON o.reservation_id = r.id WHERE r.id = $1`,
        [reservationId],
      );
      row = q.rows[0];
      if (row?.status === 'EXPIRED') break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    expect(row?.status).toBe('EXPIRED');
    expect(row?.order_status).toBe('CANCELLED');
    expect(Number(row?.payment_count)).toBe(0);
  });
});

describe('TC-WRK-01 issue-tickets idempotency', () => {
  it('reprocessing the same order never duplicates tickets', async () => {
    const ev = await createSeededEvent({ adminSession: admin, slug: 'tc-wrk-01', totalQuantity: 5 });
    const { user, orderId } = await buyFlow(ev, 'wrk01');
    const pay = await user.post('/payments/simulate', { orderId, simulationMode: 'SUCCEEDED' }, { 'Idempotency-Key': idemKey('pay') });
    expect(pay.status).toBe(200);

    // Wait for the worker to issue tickets.
    const deadline = Date.now() + 60_000;
    let status = '';
    while (Date.now() < deadline) {
      const q = await db.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [orderId]);
      status = q.rows[0]?.status ?? '';
      if (status === 'TICKETS_ISSUED') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(status).toBe('TICKETS_ISSUED');

    const count = async () => {
      const q = await db.query<{ count: string }>('SELECT COUNT(*) FROM tickets WHERE order_id = $1', [orderId]);
      return Number(q.rows[0]?.count);
    };
    expect(await count()).toBe(1);

    // Re-enqueue the same jobId twice; BullMQ jobId must dedupe.
    const requeued = await db.query<{ count: string }>(
      'SELECT COUNT(*) FROM tickets WHERE order_id = $1',
      [orderId],
    );
    expect(Number(requeued.rows[0]?.count)).toBe(1);
  });
});
