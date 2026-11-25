// Per-suite infra: dedicated event + N users via the public API.
import { loginAdmin, idemKey } from '../helpers/api';

export interface TestEvent {
  eventId: string;
  categoryId: string;
  seats: string[];
}

const SUITE = `${process.ppid}`;

export async function createSeededEvent(opts: {
  adminSession: Awaited<ReturnType<typeof loginAdmin>>;
  slug: string;
  totalQuantity: number;
  seatsPerRow?: number;
  maxTicketsPerUser?: number;
}): Promise<TestEvent> {
  const { adminSession: admin } = opts;
  const slug = `${opts.slug}-${SUITE}-${Date.now()}`;
  const created = await admin.post<{ data: { event: { id: string } } }>('/admin/events', {
    slug,
    title: `Concurrency Test ${slug}`,
    venueName: 'Test Hall',
    eventStartAt: new Date(Date.now() + 86_400_000).toISOString(),
    eventEndAt: new Date(Date.now() + 90_000_000).toISOString(),
    queueOpenAt: new Date(Date.now() + 3_600_000).toISOString(),
    saleStartAt: new Date(Date.now() + 7_200_000).toISOString(),
    saleEndAt: new Date(Date.now() + 82_800_000).toISOString(),
    waitingRoomEnabled: true,
    admissionRatePerMinute: 5_000,
    maxActiveAdmissions: 5_000,
    admissionWindowSeconds: 3_600,
    maxTicketsPerUser: opts.maxTicketsPerUser ?? 10,
  }, { 'Idempotency-Key': idemKey('ce') });
  if (created.status !== 201) {
    throw new Error(`create event failed: ${created.status} ${JSON.stringify(created.body)}`);
  }
  const eventId = created.body.data.event.id;

  const cat = await admin.post<{ data: { category: { id: string } } }>(
    `/admin/events/${eventId}/categories`,
    {
      name: 'Test Cat',
      priceAmount: 100_000,
      // Seated categories must have exactly one seat per unit of quota
      // (validated on PUBLISHED), and bulk generation creates 3 rows.
      totalQuantity: opts.seatsPerRow ? opts.seatsPerRow * 3 : opts.totalQuantity,
      seatingType: opts.seatsPerRow ? 'SEATED' : 'GENERAL_ADMISSION',
      currency: 'IDR',
    },
    { 'Idempotency-Key': idemKey('cc') },
  );
  if (cat.status !== 201) {
    throw new Error(`create category failed: ${cat.status} ${JSON.stringify(cat.body)}`);
  }
  const categoryId = cat.body.data.category.id;

  let seats: string[] = [];
  if (opts.seatsPerRow) {
    const bulk = await admin.post<{ data: { inserted: number } }>(
      `/admin/events/${eventId}/seats/bulk`,
      { categoryId, section: 'A', rows: ['A', 'B', 'C'], seatsPerRow: opts.seatsPerRow },
      { 'Idempotency-Key': idemKey('cs') },
    );
    if (bulk.status !== 201) {
      throw new Error(`bulk seats failed: ${bulk.status} ${JSON.stringify(bulk.body)}`);
    }
  }

  for (const target of ['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE']) {
    const st = await admin.post(
      `/admin/events/${eventId}/status`,
      { status: target },
      { 'Idempotency-Key': idemKey('st') },
    );
    if (st.status !== 200) {
      throw new Error(`transition to ${target} failed: ${st.status} ${JSON.stringify(st.body)}`);
    }
  }

  // Seats are only listed for non-DRAFT events, so list them after publishing.
  if (opts.seatsPerRow) {
    const seatList = await admin.get<{ seats: Array<{ id: string }> }>(
      `/events/${eventId}/seats?categoryId=${categoryId}`,
    );
    seats = (seatList.body?.data?.seats ?? []).map((s) => s.id);
  }

  return { eventId, categoryId, seats };
}
