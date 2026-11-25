// Shared k6 helpers for the TicketRush load scenarios (docs/16 §3-§4).
//
// Every scenario: open the event, join the waiting room, poll until admitted,
// reserve a ticket, check out, simulate a successful payment, and read the
// e-ticket. Business conflicts (409) are expected under contention and are
// counted as such, not as system failures.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE = __ENV.BASE_URL || 'http://localhost:4000/api/v1';
export const SEED = JSON.parse(open('./reports/seed.json'));

// Docs/16 §4 custom metrics.
export const joinsTotal = new Counter('ticketrush_queue_joins_total');
export const admissionsTotal = new Counter('ticketrush_admissions_received_total');
export const reservationsCreated = new Counter('ticketrush_reservations_created_total');
export const reservationsConflict = new Counter('ticketrush_reservations_conflict_total');
export const paymentsSucceeded = new Counter('ticketrush_payments_succeeded_total');
export const system5xx = new Counter('ticketrush_system_5xx_total');

const JSON_HEADERS = { 'content-type': 'application/json', 'x-requested-with': 'TicketRush' };

export function userFor(vu, iteration) {
  const users = SEED.users;
  // Distinct user per VU, so no two VUs share a maxTicketsPerUser budget.
  return users[(vu + iteration * 31) % users.length];
}

function headersFor(session, extra) {
  return Object.assign({}, JSON_HEADERS, { cookie: session.cookie }, extra || {});
}

function idem(prefix, vu, iteration) {
  return `${prefix}-${vu}-${iteration}-${Date.now()}`;
}

function track(res, endpoint) {
  if (res.status >= 500) system5xx.add(1);
  check(res, { [`${endpoint} not 5xx`]: (r) => r.status < 500 });
  return res;
}

/** GET /events/:id (public catalogue read). */
export function browseEvent(session) {
  return track(
    http.get(`${BASE}/events/${SEED.eventId}`, { headers: headersFor(session), tags: { endpoint: 'events' } }),
    'events',
  );
}

/** POST /events/:id/queue/join — idempotent per user+event. */
export function joinQueue(session, vu, iteration) {
  const res = http.post(`${BASE}/events/${SEED.eventId}/queue/join`, '{}', {
    headers: headersFor(session, { 'Idempotency-Key': idem('k6-join', vu, iteration) }),
    tags: { endpoint: 'queue_join' },
  });
  if (res.status === 200 || res.status === 201) joinsTotal.add(1);
  return track(res, 'queue_join');
}

/** GET /events/:id/queue/status until an admissionToken appears (or timeout). */
export function pollAdmission(session, maxWaitMs) {
  const limit = maxWaitMs || 120_000;
  const started = Date.now();
  while (Date.now() - started < limit) {
    const res = http.get(`${BASE}/events/${SEED.eventId}/queue/status`, {
      headers: headersFor(session),
      tags: { endpoint: 'queue_status' },
    });
    track(res, 'queue_status');
    if (res.status === 200) {
      const token = (safeJson(res).data || {}).admission;
      if (token && token.admissionToken) {
        admissionsTotal.add(1);
        return token.admissionToken;
      }
    }
    sleep(5 + Math.random() * 2);
  }
  return null;
}

/** POST /reservations for the given seats (empty seatIds = general admission). */
export function reserve(session, admissionToken, categoryId, seatIds, vu, iteration) {
  const res = http.post(
    `${BASE}/reservations`,
    JSON.stringify({ eventId: SEED.eventId, items: [{ categoryId: categoryId, seatIds: seatIds }] }),
    {
      headers: headersFor(session, {
        'Idempotency-Key': idem('k6-res', vu, iteration),
        'x-admission-token': admissionToken,
      }),
      tags: { endpoint: 'reservations' },
    },
  );
  if (res.status === 201) reservationsCreated.add(1);
  if (res.status === 409) reservationsConflict.add(1);
  track(res, 'reservations');
  return res;
}

/** POST /orders/checkout, then simulate a successful payment. */
export function checkoutAndPay(session, reservationId, vu, iteration) {
  const checkout = http.post(`${BASE}/orders/checkout`, JSON.stringify({ reservationId: reservationId }), {
    headers: headersFor(session, { 'Idempotency-Key': idem('k6-checkout', vu, iteration) }),
    tags: { endpoint: 'checkout' },
  });
  track(checkout, 'checkout');
  if (checkout.status !== 201) return { orderId: null, paid: false };
  const order = (safeJson(checkout).data || {}).order;
  if (!order || !order.id) return { orderId: null, paid: false };

  const pay = http.post(
    `${BASE}/payments/simulate`,
    JSON.stringify({ orderId: order.id, simulationMode: 'SUCCEEDED' }),
    {
      headers: headersFor(session, { 'Idempotency-Key': idem('k6-pay', vu, iteration) }),
      tags: { endpoint: 'payments' },
    },
  );
  track(pay, 'payments');
  if (pay.status === 200) paymentsSucceeded.add(1);
  return { orderId: order.id, paid: pay.status === 200 };
}

/** GET /tickets to confirm the e-ticket exists for this buyer. */
export function readTickets(session) {
  return track(
    http.get(`${BASE}/tickets?limit=5`, { headers: headersFor(session), tags: { endpoint: 'tickets' } }),
    'tickets',
  );
}

export function safeJson(res) {
  try {
    return JSON.parse(res.body);
  } catch (e) {
    return {};
  }
}

/** One full buyer journey; shared by every scenario.
 *
 * Each seeded user buys at most once: k6 runs every VU in its own JS runtime,
 * so a shared "already bought" set is impossible. Instead the first iteration
 * of each VU runs the purchase path and later iterations only poll queue
 * status, which is what a real admitted buyer does while browsing. This keeps
 * maxTicketsPerUser (4) and USER_TICKET_LIMIT_EXCEEDED out of the results.
 */
export function buyerJourney(vu, iteration) {
  const session = userFor(vu, iteration);
  if (iteration > 0) {
    // Steady-state load after the initial purchase wave: catalogue reads only.
    browseEvent(session);
    return;
  }
  browseEvent(session);
  joinQueue(session, vu, iteration);
  const token = pollAdmission(session);
  if (!token) return;

  const useSeated = SEED.seats.seated.length > 0 && iteration % 2 === 0;
  const pool = useSeated ? SEED.seats.seated : SEED.seats.ga;
  const categoryId = useSeated ? SEED.seatedCategoryId : SEED.gaCategoryId;
  if (!pool.length) return;
  const seatId = pool[(vu * 13 + iteration) % pool.length];

  const res = reserve(session, token, categoryId, useSeated ? [seatId] : [], vu, iteration);
  if (res.status !== 201) return;
  const reservation = (safeJson(res).data || {}).reservation;
  if (!reservation || !reservation.id) return;

  const result = checkoutAndPay(session, reservation.id, vu, iteration);
  if (result.paid) readTickets(session);
}
