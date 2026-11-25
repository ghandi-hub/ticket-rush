// TC-CON-01..04, TC-IDM-01..03 per docs/15_TEST_PLAN.md §2.1-2.2.
// Runs against the live dev stack (API :4000, PostgreSQL :5433).
import { describe, it, expect, beforeAll } from 'vitest';
import { ensureUser, idemKey, loginAdmin, waitForAdmission, type Session } from '../helpers/api';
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

/** Creates N unique users and admits each into the event queue. */
async function admittedUsers(eventId: string, count: number, prefix: string): Promise<Array<{ session: Session; token: string }>> {
  const stamp = Date.now();
  const users: Array<{ session: Session; token: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const session = await ensureUser(`${prefix}_${stamp}_${i}@test.local`);
    const join = await session.post(
      `/events/${eventId}/queue/join`,
      {},
      { 'Idempotency-Key': idemKey('join') },
    );
    if (join.status !== 200 && join.status !== 201) {
      throw new Error(`join failed: ${join.status} ${JSON.stringify(join.body)}`);
    }
    users.push({ session, token: '' });
  }
  // Admission batches run every 10s; poll all in parallel.
  await Promise.all(
    users.map(async (u) => {
      u.token = await waitForAdmission(u.session, eventId, 120_000);
    }),
  );
  return users;
}

function reserve(session: Session, eventId: string, categoryId: string, token: string, body: Record<string, unknown>) {
  return session.post(
    '/reservations',
    { eventId, items: [{ categoryId, ...body }] },
    { 'Idempotency-Key': idemKey('res'), 'x-admission-token': token },
  );
}

describe('TC-CON-01 overselling prevention (GA last ticket)', () => {
  it('exactly one of 50 parallel requests wins', async () => {
    const ev = await createSeededEvent({
      adminSession: admin,
      slug: 'tc-con-01',
      totalQuantity: 1,
      maxTicketsPerUser: 1,
    });
    const users = await admittedUsers(ev.eventId, 50, 'con01');

    const results = await Promise.all(
      users.map((u) => reserve(u.session, ev.eventId, ev.categoryId, u.token, { quantity: 1 })),
    );

    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(49);

    const cat = await db.query<{ available_quantity: number }>(
      'SELECT available_quantity FROM ticket_categories WHERE id = $1',
      [ev.categoryId],
    );
    expect(cat.rows[0]?.available_quantity).toBe(0);

    const active = await db.query<{ count: string }>(
      "SELECT COUNT(*) FROM reservations WHERE event_id = $1 AND status = 'ACTIVE'",
      [ev.eventId],
    );
    expect(Number(active.rows[0]?.count)).toBe(1);
  });
});

describe('TC-CON-02 double booking prevention (same seat)', () => {
  it('exactly one of two users locks seat VIP-A-A1', async () => {
    const ev = await createSeededEvent({
      adminSession: admin,
      slug: 'tc-con-02',
      totalQuantity: 3,
      seatsPerRow: 1,
    });
    expect(ev.seats.length).toBeGreaterThan(0);
    const seat = ev.seats[0]!;
    const users = await admittedUsers(ev.eventId, 2, 'con02');

    const results = await Promise.all(
      users.map((u) => reserve(u.session, ev.eventId, ev.categoryId, u.token, { seatIds: [seat] })),
    );

    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(1);

    const seatRow = await db.query<{ status: string; locked_by_reservation_id: string | null }>(
      'SELECT status, locked_by_reservation_id FROM seats WHERE id = $1',
      [seat],
    );
    expect(seatRow.rows[0]?.status).toBe('LOCKED');
    const winnerId = (created[0]!.body as any).data.reservation.id as string;
    expect(seatRow.rows[0]?.locked_by_reservation_id).toBe(winnerId);
  });
});

describe('TC-CON-03 deadlock-free reversed seat order', () => {
  it('4 rounds of reversed seat pairs produce no deadlock and no partial lock', async () => {
    const ev = await createSeededEvent({
      adminSession: admin,
      slug: 'tc-con-03',
      totalQuantity: 60,
      seatsPerRow: 20,
    });
    const users = await admittedUsers(ev.eventId, 2, 'con03');

    let deadlocks = 0;
    for (let i = 0; i < 4; i += 1) {
      const seatA = ev.seats[i * 2]!;
      const seatB = ev.seats[i * 2 + 1]!;
      const [a, b] = await Promise.all([
        reserve(users[0]!.session, ev.eventId, ev.categoryId, users[0]!.token, { seatIds: [seatA, seatB] }),
        reserve(users[1]!.session, ev.eventId, ev.categoryId, users[1]!.token, { seatIds: [seatB, seatA] }),
      ]);
      const codes = [a.status, b.status].sort();
      expect(codes).toEqual([201, 409]);
      if (a.status >= 500 || b.status >= 500) deadlocks += 1;
    }
    expect(deadlocks).toBe(0);

    // No seat may stay locked by a loser: every LOCKED seat belongs to a
    // reservation with matching items.
    const orphan = await db.query<{ count: string }>(
      `SELECT COUNT(*) FROM seats s
       WHERE s.event_id = $1 AND s.status = 'LOCKED'
         AND NOT EXISTS (SELECT 1 FROM reservation_items ri WHERE ri.seat_id = s.id)`,
      [ev.eventId],
    );
    expect(Number(orphan.rows[0]?.count)).toBe(0);
  });
});

describe('TC-IDM-01 duplicate checkout', () => {
  it('5 parallel identical checkouts create exactly one order', async () => {
    const ev = await createSeededEvent({ adminSession: admin, slug: 'tc-idm-01', totalQuantity: 5 });
    const [user] = await admittedUsers(ev.eventId, 1, 'idm01');
    const res = await reserve(user!.session, ev.eventId, ev.categoryId, user!.token, { quantity: 1 });
    expect(res.status).toBe(201);
    const reservationId = (res.body as any).data.reservation.id as string;

    const key = idemKey('ck');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        user!.session.post('/orders/checkout', { reservationId }, { 'Idempotency-Key': key }),
      ),
    );

    const ok = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(ok.length + conflicts.length).toBe(5);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(results.some((r) => r.status >= 500)).toBe(false);

    const orders = await db.query<{ count: string }>(
      'SELECT COUNT(*) FROM orders WHERE reservation_id = $1',
      [reservationId],
    );
    expect(Number(orders.rows[0]?.count)).toBe(1);

    const replay = await user!.session.post('/orders/checkout', { reservationId }, { 'Idempotency-Key': key });
    expect(replay.status).toBe(201);
    expect((replay.body as any).data.order.id).toBe((ok[0]!.body as any).data.order.id);
  });
});

describe('TC-IDM-02 duplicate payment confirmation', () => {
  it('same payment row and one order.paid outbox event', async () => {
    const ev = await createSeededEvent({ adminSession: admin, slug: 'tc-idm-02', totalQuantity: 5 });
    const [user] = await admittedUsers(ev.eventId, 1, 'idm02');
    const res = await reserve(user!.session, ev.eventId, ev.categoryId, user!.token, { quantity: 1 });
    const reservationId = (res.body as any).data.reservation.id as string;
    const ck = await user!.session.post('/orders/checkout', { reservationId }, { 'Idempotency-Key': idemKey('ck') });
    expect(ck.status).toBe(201);
    const orderId = (ck.body as any).data.order.id as string;

    const key = idemKey('pay');
    const first = await user!.session.post('/payments/simulate', { orderId, simulationMode: 'SUCCEEDED' }, { 'Idempotency-Key': key });
    const second = await user!.session.post('/payments/simulate', { orderId, simulationMode: 'SUCCEEDED' }, { 'Idempotency-Key': key });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((second.body as any).data.payment.id).toBe((first.body as any).data.payment.id);
    expect((second.body as any).data.payment.paymentReference).toBe((first.body as any).data.payment.paymentReference);

    const pays = await db.query<{ count: string }>('SELECT COUNT(*) FROM payments WHERE order_id = $1', [orderId]);
    expect(Number(pays.rows[0]?.count)).toBe(1);
    const outbox = await db.query<{ count: string }>(
      "SELECT COUNT(*) FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'order.paid'",
      [orderId],
    );
    expect(Number(outbox.rows[0]?.count)).toBe(1);
  });
});

describe('TC-IDM-03 idempotency key reuse with different payload', () => {
  it('returns 422 IDEMPOTENCY_PAYLOAD_MISMATCH', async () => {
    const ev = await createSeededEvent({
      adminSession: admin,
      slug: 'tc-idm-03',
      totalQuantity: 10,
      seatsPerRow: 5,
    });
    const [user] = await admittedUsers(ev.eventId, 1, 'idm03');
    const key = idemKey('reuse');
    const first = await user!.session.post(
      '/reservations',
      { eventId: ev.eventId, items: [{ categoryId: ev.categoryId, seatIds: [ev.seats[0]] }] },
      { 'Idempotency-Key': key, 'x-admission-token': user!.token },
    );
    expect(first.status).toBe(201);

    const second = await user!.session.post(
      '/reservations',
      { eventId: ev.eventId, items: [{ categoryId: ev.categoryId, seatIds: [ev.seats[1]] }] },
      { 'Idempotency-Key': key, 'x-admission-token': user!.token },
    );
    expect(second.status).toBe(422);
    expect((second.body as any).error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
  });
});
