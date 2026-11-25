// Events repository: all events/ticket_categories/seats SQL lives here.
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db, events, seats, ticketCategories } from '@ticketrush/db';
import type { Executor } from '../audit/audit.service.js';
import type { ListEventsQuery } from './events.schema.js';

const PUBLIC_STATUSES = ['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE', 'SOLD_OUT'] as const;

export async function listAllEvents(query: ListEventsQuery) {
  const conditions = [isNull(events.deletedAt)];
  if (query.status) {
    conditions.push(eq(events.status, query.status));
  }
  if (query.q) {
    const pattern = `%${query.q}%`;
    conditions.push(or(ilike(events.title, pattern), ilike(events.venueName, pattern))!);
  }

  const where = and(...conditions);
  const sortColumn = query.sortBy === 'created_at' ? events.createdAt : events.eventStartAt;
  const orderBy = query.sortOrder === 'desc' ? desc(sortColumn) : asc(sortColumn);

  const [rows, totalRow] = await Promise.all([
    db
      .select()
      .from(events)
      .where(where)
      .orderBy(orderBy)
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ value: count() }).from(events).where(where),
  ]);

  return { rows, total: Number(totalRow[0]?.value ?? 0) };
}

export async function listPublicEvents(query: ListEventsQuery) {
  const conditions = [isNull(events.deletedAt), inArray(events.status, [...PUBLIC_STATUSES])];
  if (query.status) {
    conditions.push(eq(events.status, query.status));
  }
  if (query.q) {
    const pattern = `%${query.q}%`;
    conditions.push(or(ilike(events.title, pattern), ilike(events.venueName, pattern))!);
  }

  const where = and(...conditions);
  const sortColumn = query.sortBy === 'created_at' ? events.createdAt : events.eventStartAt;
  const orderBy = query.sortOrder === 'desc' ? desc(sortColumn) : asc(sortColumn);

  const [rows, totalRow] = await Promise.all([
    db
      .select()
      .from(events)
      .where(where)
      .orderBy(orderBy)
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ value: count() }).from(events).where(where),
  ]);

  return { rows, total: Number(totalRow[0]?.value ?? 0) };
}

export async function findEventById(id: string, exec: Executor = db) {
  const rows = await exec.select().from(events).where(and(eq(events.id, id), isNull(events.deletedAt))).limit(1);
  return rows[0] ?? null;
}

export async function findBySlug(slug: string) {
  const rows = await db.select().from(events).where(and(eq(events.slug, slug), isNull(events.deletedAt))).limit(1);
  return rows[0] ?? null;
}

export async function listCategoriesByEvent(eventId: string, exec: Executor = db) {
  return exec
    .select()
    .from(ticketCategories)
    .where(eq(ticketCategories.eventId, eventId))
    .orderBy(asc(ticketCategories.sortOrder), asc(ticketCategories.name));
}

export async function findCategoryById(categoryId: string, exec: Executor = db) {
  const rows = await exec.select().from(ticketCategories).where(eq(ticketCategories.id, categoryId)).limit(1);
  return rows[0] ?? null;
}

export async function listSeatsByEvent(eventId: string, filters: { categoryId?: string; section?: string }) {
  const conditions = [eq(seats.eventId, eventId)];
  if (filters.categoryId) conditions.push(eq(seats.categoryId, filters.categoryId));
  if (filters.section) conditions.push(eq(seats.section, filters.section));
  return db
    .select()
    .from(seats)
    .where(and(...conditions))
    .orderBy(asc(seats.section), asc(seats.rowLabel), asc(seats.seatNumber));
}

export async function countSeatsByCategory(categoryId: string, exec: Executor = db) {
  const rows = await exec
    .select({ value: count() })
    .from(seats)
    .where(eq(seats.categoryId, categoryId));
  return Number(rows[0]?.value ?? 0);
}

export async function insertEvent(
  values: typeof events.$inferInsert,
  exec: Executor = db,
): Promise<typeof events.$inferSelect> {
  const rows = await exec.insert(events).values(values).returning();
  return rows[0]!;
}

export function updateEvent(
  id: string,
  patch: Partial<typeof events.$inferInsert>,
  exec: Executor = db,
): Promise<typeof events.$inferSelect[]> {
  return exec
    .update(events)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(events.id, id))
    .returning();
}

export async function insertCategory(
  values: typeof ticketCategories.$inferInsert,
  exec: Executor = db,
): Promise<typeof ticketCategories.$inferSelect> {
  const rows = await exec.insert(ticketCategories).values(values).returning();
  return rows[0]!;
}

export function updateCategory(
  id: string,
  patch: Partial<typeof ticketCategories.$inferInsert>,
  exec: Executor = db,
): Promise<typeof ticketCategories.$inferSelect[]> {
  return exec
    .update(ticketCategories)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(ticketCategories.id, id))
    .returning();
}

export interface GeneratedSeat {
  eventId: string;
  categoryId: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  label: string;
}

/** Bulk insert; conflicting (event, section, row, number) rows are skipped (BR-007). */
export async function insertSeats(generated: GeneratedSeat[], exec: Executor = db) {
  if (generated.length === 0) return [];
  return exec
    .insert(seats)
    .values(generated)
    .onConflictDoNothing()
    .returning({ id: seats.id, categoryId: seats.categoryId, status: seats.status });
}

/** BR-008: only AVAILABLE <-> BLOCKED; other target statuses are rejected by the service. */
export async function updateSeatStatus(seatId: string, status: 'AVAILABLE' | 'BLOCKED', exec: Executor = db) {
  const from = status === 'BLOCKED' ? 'AVAILABLE' : 'BLOCKED';
  return exec
    .update(seats)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(seats.id, seatId), eq(seats.status, from), inArray(seats.status, ['AVAILABLE', 'BLOCKED'])))
    .returning();
}

export async function incrementCategoryAvailable(categoryId: string, delta: number, exec: Executor = db) {
  await exec
    .update(ticketCategories)
    .set({
      availableQuantity: sql`LEAST(${ticketCategories.availableQuantity} + ${delta}, ${ticketCategories.totalQuantity})`,
      updatedAt: new Date(),
    })
    .where(eq(ticketCategories.id, categoryId));
}

/** BR-005: event is publishable when >= 1 category with totalQuantity > 0; SEATED categories fully seated. */
export async function checkPublishPreconditions(eventId: string, exec: Executor = db) {
  const categories = await listCategoriesByEvent(eventId, exec);
  if (categories.length === 0) {
    return { ok: false as const, reason: 'Event must have at least one ticket category before publishing' };
  }
  for (const category of categories) {
    if (category.totalQuantity <= 0) {
      return { ok: false as const, reason: `Category ${category.name} has totalQuantity <= 0` };
    }
    if (category.seatingType === 'SEATED') {
      const seatCount = await countSeatsByCategory(category.id, exec);
      if (seatCount !== category.totalQuantity) {
        return {
          ok: false as const,
          reason: `SEATED category ${category.name} has ${seatCount} seats but totalQuantity ${category.totalQuantity}`,
        };
      }
    }
  }
  return { ok: true as const, reason: null };
}

/** BR-009 helper: does the event have any sellable inventory left? */
export async function hasSellableInventory(eventId: string, exec: Executor = db) {
  const categories = await exec
    .select({ availableQuantity: ticketCategories.availableQuantity })
    .from(ticketCategories)
    .where(eq(ticketCategories.eventId, eventId));
  const anyCategoryAvailable = categories.some((c) => c.availableQuantity > 0);
  if (anyCategoryAvailable) return true;
  const seatsLeft = await exec
    .select({ value: count() })
    .from(seats)
    .where(and(eq(seats.eventId, eventId), inArray(seats.status, ['AVAILABLE', 'LOCKED'])));
  return Number(seatsLeft[0]?.value ?? 0) > 0;
}

export function upcomingOnly() {
  return gte(events.eventStartAt, new Date());
}
