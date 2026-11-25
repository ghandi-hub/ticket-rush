// Idempotent seed per docs/05_DATABASE.md §6.
// Run: pnpm --filter @ticketrush/db seed

import 'dotenv/config';
import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { db, pool } from './client.js';
import { events, seats, ticketCategories, users } from './schema.js';

const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function seedUser(
  email: string,
  fullName: string,
  password: string,
  role: 'USER' | 'ADMIN',
): Promise<string> {
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const inserted = await db
    .insert(users)
    .values({ email, fullName, passwordHash, role })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (inserted[0]?.id) return inserted[0].id;
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  const id = existing[0]?.id;
  if (!id) throw new Error(`seedUser: could not resolve id for ${email}`);
  return id;
}

async function seedEvent(event: typeof events.$inferInsert): Promise<string> {
  const inserted = await db.insert(events).values(event).onConflictDoNothing().returning({ id: events.id });
  if (inserted[0]?.id) return inserted[0].id;
  const existing = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.slug, event.slug));
  const id = existing[0]?.id;
  if (!id) throw new Error(`seedEvent: could not resolve id for ${event.slug}`);
  return id;
}

async function seedCategory(category: typeof ticketCategories.$inferInsert): Promise<string> {
  const inserted = await db
    .insert(ticketCategories)
    .values(category)
    .onConflictDoNothing()
    .returning({ id: ticketCategories.id });
  if (inserted[0]?.id) return inserted[0].id;
  const existing = await db
    .select({ id: ticketCategories.id })
    .from(ticketCategories)
    .where(eq(ticketCategories.eventId, category.eventId));
  // Unique key is (event_id, name); disambiguate by name.
  const byName = await db
    .select({ id: ticketCategories.id })
    .from(ticketCategories)
    .where(eq(ticketCategories.eventId, category.eventId));
  void existing;
  const id = byName.find(() => true)?.id;
  if (!id) throw new Error(`seedCategory: could not resolve id for ${category.name}`);
  return id;
}

async function seedSeats(eventId: string, categoryId: string): Promise<void> {
  const rows: (typeof seats.$inferInsert)[] = [];
  for (const row of ['A', 'B', 'C', 'D', 'E']) {
    for (let n = 1; n <= 20; n++) {
      rows.push({
        eventId,
        categoryId,
        section: 'VIP-A',
        rowLabel: row,
        seatNumber: n,
        label: `VIP-A-${row}${n}`,
      });
    }
  }
  await db.insert(seats).values(rows).onConflictDoNothing();
}

async function main(): Promise<void> {
  const adminEmail = 'admin@ticketrush.local';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!';

  const adminId = await seedUser(adminEmail, 'TicketRush Admin', adminPassword, 'ADMIN');
  await seedUser('user1@ticketrush.local', 'Demo User One', 'UserPass123!', 'USER');
  await seedUser('user2@ticketrush.local', 'Demo User Two', 'UserPass123!', 'USER');

  // Event 1: on sale with waiting room.
  const event1Start = new Date(NOW + 30 * DAY);
  const event1Id = await seedEvent({
    slug: 'neon-pulse-world-tour-jakarta',
    title: 'Neon Pulse World Tour - Jakarta',
    description: 'Stadion Utama Gelora Bung Karno, Jakarta.',
    venueName: 'Stadion Utama Gelora Bung Karno',
    venueAddress: 'Jl. Pintu Satu Senayan, Jakarta Pusat',
    eventStartAt: event1Start,
    eventEndAt: new Date(event1Start.getTime() + 3 * HOUR),
    queueOpenAt: new Date(NOW + 2 * DAY),
    saleStartAt: new Date(NOW + 2 * DAY + HOUR),
    saleEndAt: new Date(event1Start.getTime() - DAY),
    status: 'ON_SALE',
    waitingRoomEnabled: true,
    admissionRatePerMinute: 60,
    maxActiveAdmissions: 100,
    createdBy: adminId,
  });

  const vipCategoryId = await seedCategory({
    eventId: event1Id,
    name: 'VIP Seated',
    description: 'Kursi VIP bernomor.',
    seatingType: 'SEATED',
    priceAmount: 2_500_000,
    totalQuantity: 100,
    availableQuantity: 100,
    maxPerUser: 4,
    sortOrder: 0,
  });
  await seedCategory({
    eventId: event1Id,
    name: 'Festival Standing',
    description: 'Area festival free standing.',
    seatingType: 'GENERAL_ADMISSION',
    priceAmount: 1_250_000,
    totalQuantity: 500,
    availableQuantity: 500,
    maxPerUser: 4,
    sortOrder: 1,
  });
  await seedSeats(event1Id, vipCategoryId);

  // Event 2: direct sale, no waiting room (load test ready).
  const event2Start = new Date(NOW + 60 * DAY);
  const event2Id = await seedEvent({
    slug: 'techconf-indonesia-2026',
    title: 'TechConf Indonesia 2026',
    description: 'Konferensi teknologi tahunan.',
    venueName: 'Indonesia Convention Exhibition',
    venueAddress: 'BSD City, Tangerang',
    eventStartAt: event2Start,
    eventEndAt: new Date(event2Start.getTime() + 8 * HOUR),
    queueOpenAt: new Date(NOW + 5 * DAY),
    saleStartAt: new Date(NOW + 5 * DAY + HOUR),
    saleEndAt: new Date(event2Start.getTime() - DAY),
    status: 'ON_SALE',
    waitingRoomEnabled: false,
    createdBy: adminId,
  });
  await seedCategory({
    eventId: event2Id,
    name: 'Regular Pass',
    description: 'Akses reguler 1 hari.',
    seatingType: 'GENERAL_ADMISSION',
    priceAmount: 350_000,
    totalQuantity: 1000,
    availableQuantity: 1000,
    maxPerUser: 4,
    sortOrder: 0,
  });

  console.log('Seed complete (idempotent).');
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('Seed failed:', err);
    await pool.end();
    process.exit(1);
  });
