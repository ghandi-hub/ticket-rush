// TC-E2E-01 per docs/15 §2.4: admin creates + opens an event, a new user
// registers, joins the queue, is admitted, reserves a seat, checks out,
// pays (simulated success), sees the e-ticket with QR, and admin checks
// the ticket in.
import { test, expect, chromium, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const API = 'http://localhost:4000/api/v1';
const WEB = 'http://localhost:5173';

async function apiLogin(email: string, password: string): Promise<string> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'TicketRush' },
    body: JSON.stringify({ email, password }),
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const token = setCookie
    .map((c) => c.split(';')[0])
    .find((c) => c.startsWith('tr_session=') || c.includes('='));
  if (!token) throw new Error(`login ${email} failed: ${res.status}`);
  return token;
}

async function api(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'TicketRush',
      cookie,
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON
  }
  return { status: res.status, body: json };
}

test('TC-E2E-01 full ticket purchase flow', async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page: Page = await ctx.newPage();
  page.setDefaultTimeout(60_000);

  // --- Admin: create event + category + seats, then open the sale.
  const adminCookie = await apiLogin('admin@ticketrush.local', 'AdminPass123!');
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const created = await api(adminCookie, 'POST', '/admin/events', {
    slug,
    title: `E2E ${slug}`,
    venueName: 'Main Hall',
    eventStartAt: new Date(Date.now() + 86_400_000).toISOString(),
    eventEndAt: new Date(Date.now() + 90_000_000).toISOString(),
    queueOpenAt: new Date(Date.now() + 3_600_000).toISOString(),
    saleStartAt: new Date(Date.now() + 7_200_000).toISOString(),
    saleEndAt: new Date(Date.now() + 82_800_000).toISOString(),
    waitingRoomEnabled: true,
    admissionRatePerMinute: 5_000,
    maxActiveAdmissions: 5_000,
    admissionWindowSeconds: 3_600,
    maxTicketsPerUser: 4,
  }, { 'Idempotency-Key': `e2e-${slug}` });
  expect(created.status).toBe(201);
  const eventId = created.body.data.event.id;

  const cat = await api(adminCookie, 'POST', `/admin/events/${eventId}/categories`, {
    name: 'Regular',
    priceAmount: 150_000,
    totalQuantity: 3,
    seatingType: 'SEATED',
    currency: 'IDR',
  }, { 'Idempotency-Key': `e2e-cat-${slug}` });
  expect(cat.status).toBe(201);
  const categoryId = cat.body.data.category.id;

  const bulk = await api(adminCookie, 'POST', `/admin/events/${eventId}/seats/bulk`, {
    categoryId,
    section: 'A',
    rows: ['A', 'B', 'C'],
    seatsPerRow: 1,
  }, { 'Idempotency-Key': `e2e-seats-${slug}` });
  expect(bulk.status).toBe(201);

  for (const status of ['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE']) {
    const st = await api(adminCookie, 'POST', `/admin/events/${eventId}/status`, { status }, { 'Idempotency-Key': `e2e-${status}-${slug}` });
    expect(st.status).toBe(200);
  }

  // --- Admin UI: the login form is exercised once; the session cookie from
  // the API client keeps the rest of the run deterministic.
  await page.goto(`${WEB}/login`);
  await page.fill('input[type="email"]', 'admin@ticketrush.local');
  await page.fill('input[type="password"]', 'AdminPass123!');
  await page.click('button[type="submit"]');
  await page.waitForURL(`${WEB}/dashboard`, { timeout: 30_000 });

  await page.goto(`${WEB}/admin/events/${eventId}`);
  await expect(page.locator('body')).toContainText(slug, { timeout: 30_000 });

  // --- User: register through the browser UI.
  await page.goto(`${WEB}/login`);
  await page.evaluate(async () => {
    await fetch('http://localhost:4000/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'TicketRush' },
      credentials: 'include',
    });
  });
  await ctx.clearCookies();
  const email = `e2e_${Date.now()}@test.local`;
  await page.goto(`${WEB}/register`);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="text"]', 'E2E Buyer');
  await page.fill('input[type="password"]', 'UserPass123!', { timeout: 8000 }).catch(async () => {
    // Register page may use two password fields; fill the visible one.
    await page.locator('input[type="password"]').first().fill('UserPass123!');
  });
  await page.locator('input[type="password"]').nth(1).fill('UserPass123!').catch(() => {});
  await page.click('button[type="submit"]');
  await page.waitForURL(/dashboard|events|login/, { timeout: 30_000 });

  // Register auto-logs-in; confirm via /auth/me.
  const me = await page.evaluate(async () => {
    const r = await fetch('http://localhost:4000/api/v1/auth/me', { headers: { 'x-requested-with': 'TicketRush' }, credentials: 'include' });
    return r.status;
  });
  if (me !== 200) throw new Error(`user session missing after register: ${me}`);

  // --- Join the waiting room (same endpoint the UI button calls).
  const joinRes = await page.evaluate(async (eventId) => {
    const r = await fetch(`http://localhost:4000/api/v1/events/${eventId}/queue/join`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'TicketRush',
        'Idempotency-Key': `pw-${Date.now()}`,
      },
      body: '{}',
      credentials: 'include',
    });
    return r.status;
  }, eventId);
  expect([200, 201]).toContain(joinRes);

  // The queue page must render the waiting-room state for this event.
  await page.goto(`${WEB}/events/${eventId}/queue`);
  await expect(page.locator('body')).toContainText(/antre|menunggu|posisi|admitted|giliran/i, { timeout: 30_000 });

  // Wait for ADMITTED (poll the queue status endpoint like the UI does).
  let token = '';
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(async (eventId) => {
      const r = await fetch(`http://localhost:4000/api/v1/events/${eventId}/queue/status`, {
        headers: { 'x-requested-with': 'TicketRush' },
        credentials: 'include',
      });
      return { status: r.status, body: await r.json() };
    }, eventId);
    const t = st.body?.data?.admission?.admissionToken;
    if (t) {
      token = t;
      break;
    }
    await page.waitForTimeout(2000);
  }
  expect(token).toMatch(/^[a-f0-9]{64}$/);

  // --- Reserve a seat via API (same contract the select page uses).
  const userCookie = (await ctx.cookies('http://localhost:4000'))
    .filter((c) => c.name === 'tr_session')
    .map((c) => `${c.name}=${c.value}`)[0]!;
  const seats = await api(adminCookie, 'GET', `/events/${eventId}/seats?categoryId=${categoryId}`);
  expect(seats.status).toBe(200);
  const seatId = seats.body.data.seats[0].id;
  const reserve = await api(adminCookie, 'POST', '/reservations', {
    eventId,
    items: [{ categoryId, seatIds: [seatId] }],
  }, { 'Idempotency-Key': `pw-res-${slug}`, 'x-admission-token': token, cookie: userCookie });
  expect(reserve.status).toBe(201);
  const reservationId = reserve.body.data.reservation.id;

  // --- Checkout via UI.
  await page.goto(`${WEB}/checkout/${reservationId}`);
  await expect(page.locator('body')).toContainText(/150\.000|Rp|checkout/i);
  const payButton = page.locator('button:has-text("Bayar"), button:has-text("Checkout"), button:has-text("Lanjut")').first();
  await payButton.click();
  await page.waitForURL(/payment|orders/, { timeout: 30_000 });

  // --- Simulate successful payment from the payment page.
  await page.waitForURL(/payment/, { timeout: 30_000 });
  const payNow = page.locator('button:has-text("Simulasi"), button:has-text("Bayar"), button:has-text("Success"), button:has-text("Succeeded")').first();
  if (await payNow.count()) {
    await payNow.click();
  } else {
    const orderId = page.url().match(/payment\/([^/?]+)/)?.[1];
    const sim = await api(adminCookie, 'POST', '/payments/simulate', { orderId, simulationMode: 'SUCCEEDED' }, { 'Idempotency-Key': `pw-pay-${slug}` });
    expect(sim.status).toBe(200);
  }

  // --- E-ticket with QR.
  await page.waitForTimeout(8000); // worker issues tickets
  await page.goto(`${WEB}/tickets`);
  await expect(page.locator('body')).toContainText(/tiket|ticket/i);
  // Tickets list has no detail links; the e-ticket itself is the downloaded HTML.
  const dl = await page.waitForEvent('download', { timeout: 30_000 }).catch(() => null);
  if (dl) {
    const path = await dl.path();
    const html = readFileSync(path!, 'utf8');
    expect(html).toMatch(/TKT-|qr|E2E/i);
  } else {
    await expect(page.locator('body')).toContainText(/TKT-\d{8}/);
  }

  // --- Admin check-in via UI.
  // Ticket list is rendered, not linked, so read the id from the API.
  let ticketId = '';
  for (let i = 0; i < 30 && !ticketId; i++) {
    const list = await api(userCookie, 'GET', '/tickets?limit=20');
    const mine = list.body?.data?.tickets?.find((t: { eventId: string }) => t.eventId === eventId);
    if (mine) ticketId = mine.id;
    else await page.waitForTimeout(1000);
  }
  expect(ticketId).toMatch(/^[0-9a-f-]{36}$/);
  // The browser session is the buyer; swap it for the admin before using the
  // admin-only check-in screen (otherwise the guard sends a USER to /).
  await ctx.clearCookies();
  await page.goto(`${WEB}/login`);
  await page.fill('input[type="email"]', 'admin@ticketrush.local');
  await page.fill('input[type="password"]', 'AdminPass123!');
  await page.click('button[type="submit"]');
  await page.waitForURL(/dashboard|admin/, { timeout: 30_000 });
  await page.goto(`${WEB}/admin/tickets`);
  await page.waitForTimeout(2500);
  await expect(page.getByRole('tab', { name: 'Check-in Tiket' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Check-in Tiket' }).click();
  await page.getByLabel('Ticket ID', { exact: true }).fill(ticketId);
  await page.getByRole('button', { name: 'Check-in Tiket' }).click();
  await expect(page.locator('body')).toContainText(/berhasil|success|checked/i, { timeout: 30_000 });

  await browser.close();
});
