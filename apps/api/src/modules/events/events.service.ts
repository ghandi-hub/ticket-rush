// Events service: business rules BR-004..BR-009, event state machine (docs/08 §1).
import { ApiError, ERROR_CODES, EVENT_STATUS } from '@ticketrush/shared';
import type { EventStatus } from '@ticketrush/shared';
import { db } from '@ticketrush/db';
import type { z } from 'zod';
import { writeAuditLog } from '../audit/audit.service.js';
import type { Executor } from '../audit/audit.service.js';
import * as repo from './events.repository.js';
import {
  bulkSeatGenerateSchema,
  categoryCreateSchema,
  categoryUpdateSchema,
  eventCreateSchema,
  eventStatusBodySchema,
  eventUpdateSchema,
  listEventsQuerySchema,
  listSeatsQuerySchema,
  seatStatusBodySchema,
} from './events.schema.js';
import type {
  BulkSeatGenerateInput,
  CategoryUpdateInput,
  ListEventsQuery,
} from './events.schema.js';

type EventRow = NonNullable<Awaited<ReturnType<typeof repo.findEventById>>>;

// ---------------------------------------------------------------------------
// State machine (docs/08_STATE_MACHINES.md §1)

const EVENT_TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  DRAFT: ['PUBLISHED', 'CANCELLED'],
  PUBLISHED: ['QUEUE_OPEN', 'ON_SALE', 'CANCELLED'],
  QUEUE_OPEN: ['ON_SALE', 'CANCELLED'],
  ON_SALE: ['SOLD_OUT', 'CLOSED', 'CANCELLED'],
  SOLD_OUT: ['ON_SALE', 'CLOSED', 'CANCELLED'],
  CLOSED: [],
  CANCELLED: [],
};

export function assertTransition(from: EventStatus, to: EventStatus): void {
  if (!EVENT_TRANSITIONS[from].includes(to)) {
    throw ApiError.invalidStateTransition('event', from, to);
  }
}

/** Statuses where BR-006 (category immutability after sale starts) applies. */
const SALE_STARTED: readonly EventStatus[] = ['QUEUE_OPEN', 'ON_SALE', 'SOLD_OUT', 'CLOSED'];

/** Validate `data` with a Zod schema; throw a 400 VALIDATION_ERROR on failure. */
function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first ? first.path.map(String).join('.') : 'body';
    const message = first ? first.message : 'Invalid payload';
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, `${path}: ${message}`);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Public catalog

export async function listEvents(query: unknown) {
  const q = parse(listEventsQuerySchema, query);
  const { rows, total } = await repo.listPublicEvents(q);
  return {
    events: rows,
    pagination: {
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.limit)),
    },
  };
}

export async function listAdminEvents(query: unknown) {
  const q = parse(listEventsQuerySchema, query);
  const { rows, total } = await repo.listAllEvents(q);
  return {
    events: rows,
    pagination: {
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.limit)),
    },
  };
}

function toEventSummary(event: EventRow) {
  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    description: event.description,
    venueName: event.venueName,
    venueAddress: event.venueAddress,
    bannerUrl: event.bannerUrl,
    eventStartAt: event.eventStartAt,
    eventEndAt: event.eventEndAt,
    queueOpenAt: event.queueOpenAt,
    saleStartAt: event.saleStartAt,
    saleEndAt: event.saleEndAt,
    status: event.status,
    waitingRoomEnabled: event.waitingRoomEnabled,
    maxTicketsPerUser: event.maxTicketsPerUser,
    createdAt: event.createdAt,
  };
}

export async function getPublicEvent(eventId: string) {
  const event = await requireVisibleEvent(eventId);
  const categories = await repo.listCategoriesByEvent(event.id);
  return {
    event: toEventSummary(event),
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      seatingType: c.seatingType,
      priceAmount: c.priceAmount,
      currency: c.currency,
      totalQuantity: c.totalQuantity,
      availableQuantity: c.availableQuantity,
      maxPerUser: c.maxPerUser,
    })),
  };
}

export async function getAdminEvent(eventId: string) {
  const event = await repo.findEventById(eventId);
  if (!event) throw ApiError.notFound('Event not found');
  const categories = await repo.listCategoriesByEvent(event.id);
  return {
    event,
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      seatingType: c.seatingType,
      priceAmount: c.priceAmount,
      currency: c.currency,
      totalQuantity: c.totalQuantity,
      availableQuantity: c.availableQuantity,
      maxPerUser: c.maxPerUser,
    })),
  };
}

export async function getEventCategories(eventId: string) {
  const event = await requireVisibleEvent(eventId);
  const categories = await repo.listCategoriesByEvent(event.id);
  return {
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      seatingType: c.seatingType,
      priceAmount: c.priceAmount,
      currency: c.currency,
      totalQuantity: c.totalQuantity,
      availableQuantity: c.availableQuantity,
      maxPerUser: c.maxPerUser,
    })),
  };
}

export async function getEventSeats(eventId: string, query: unknown) {
  const q = parse(listSeatsQuerySchema, query);
  const event = await requireVisibleEvent(eventId);
  const seats = await repo.listSeatsByEvent(event.id, q);
  return {
    seats: seats.map((s) => ({
      id: s.id,
      categoryId: s.categoryId,
      section: s.section,
      rowLabel: s.rowLabel,
      seatNumber: s.seatNumber,
      label: s.label,
      status: s.status,
    })),
  };
}

async function requireVisibleEvent(eventId: string): Promise<EventRow> {
  const event = await repo.findEventById(eventId);
  if (!event) throw ApiError.notFound('Event not found');
  // Public catalog never exposes DRAFT or CANCELLED events.
  if (event.status === 'DRAFT' || event.status === 'CANCELLED') {
    throw ApiError.notFound('Event not found');
  }
  return event;
}

// ---------------------------------------------------------------------------
// Admin CRUD

export interface AdminContext {
  actorUserId: string;
  requestId: string;
  ipAddress: string;
}

export async function createEvent(body: unknown, ctx: AdminContext) {
  const input = parse(eventCreateSchema, body);
  const existing = await repo.findBySlug(input.slug);
  if (existing) throw ApiError.conflict('Event slug already exists');

  const event = await db.transaction(async (tx) => {
    const created = await repo.insertEvent(
      {
        ...input,
        eventStartAt: new Date(input.eventStartAt),
        eventEndAt: new Date(input.eventEndAt),
        queueOpenAt: new Date(input.queueOpenAt),
        saleStartAt: new Date(input.saleStartAt),
        saleEndAt: new Date(input.saleEndAt),
        bannerUrl: input.bannerUrl ?? null,
        status: 'DRAFT',
        createdBy: ctx.actorUserId,
      },
      tx,
    );
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'EVENT_CREATE',
      entityType: 'event',
      entityId: created.id,
      afterState: { status: created.status, slug: created.slug, title: created.title },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return created;
  });
  return { event: toEventSummary(event) };
}

export async function updateEvent(eventId: string, body: unknown, ctx: AdminContext) {
  const input = parse(eventUpdateSchema, body);
  return db.transaction(async (tx) => {
    const event = await repo.findEventById(eventId, tx);
    if (!event) throw ApiError.notFound('Event not found');

    const patch: Record<string, unknown> = { ...input };
    for (const field of ['eventStartAt', 'eventEndAt', 'queueOpenAt', 'saleStartAt', 'saleEndAt']) {
      if (typeof patch[field] === 'string') patch[field] = new Date(patch[field] as string);
    }
    if (input.slug !== undefined && input.slug !== event.slug) {
      const clash = await repo.findBySlug(input.slug);
      if (clash) throw ApiError.conflict('Event slug already exists');
    }

    // BR-006: after sale started, seating_type per category and inventory floors are protected
    // (enforced at category level below); event metadata itself stays editable.
    if (SALE_STARTED.includes(event.status)) {
      delete patch.waitingRoomEnabled;
    }

    const updated = await repo.updateEvent(eventId, patch, tx);
    if (updated.length === 0) throw ApiError.notFound('Event not found');
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'EVENT_UPDATE',
      entityType: 'event',
      entityId: event.id,
      beforeState: { status: event.status, title: event.title, slug: event.slug },
      afterState: { status: updated[0]!.status, title: updated[0]!.title, slug: updated[0]!.slug },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return { event: toEventSummary(updated[0]!) };
  });
}

export async function transitionEventStatus(eventId: string, body: unknown, ctx: AdminContext) {
  const input = parse(eventStatusBodySchema, body);
  return db.transaction(async (tx) => {
    const event = await repo.findEventById(eventId, tx);
    if (!event) throw ApiError.notFound('Event not found');
    const from = event.status;
    const to = input.status;
    assertTransition(from, to);

    if (from === 'DRAFT' && to === 'PUBLISHED') {
      const check = await repo.checkPublishPreconditions(eventId, tx);
      if (!check.ok) {
        throw new ApiError(422, ERROR_CODES.VALIDATION_ERROR, check.reason ?? 'Publish precondition failed');
      }
    }

    const updated = await repo.updateEvent(eventId, { status: to }, tx);
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'EVENT_STATUS_TRANSITION',
      entityType: 'event',
      entityId: event.id,
      beforeState: { status: from },
      afterState: { status: to },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return { event: toEventSummary(updated[0]!) };
  });
}

export async function addCategory(eventId: string, body: unknown, ctx: AdminContext) {
  const input = parse(categoryCreateSchema, body);
  return db.transaction(async (tx) => {
    const event = await repo.findEventById(eventId, tx);
    if (!event) throw ApiError.notFound('Event not found');
    if (event.status === 'CLOSED' || event.status === 'CANCELLED') {
      throw new ApiError(422, ERROR_CODES.VALIDATION_ERROR, `Cannot add categories to a ${event.status} event`);
    }
    const category = await repo
      .insertCategory(
        {
          eventId: event.id,
          name: input.name,
          description: input.description ?? '',
          seatingType: input.seatingType,
          priceAmount: input.priceAmount,
          currency: input.currency ?? 'IDR',
          totalQuantity: input.totalQuantity,
          availableQuantity: input.totalQuantity,
          maxPerUser: input.maxPerUser ?? 4,
          sortOrder: input.sortOrder ?? 0,
        },
        tx,
      )
      .catch((err: unknown) => {
        // idx_categories_event_name: a duplicate name for the same event is a
        // client conflict, not a server fault.
        if (typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505') {
          throw ApiError.conflict('A category with this name already exists for this event');
        }
        throw err;
      });
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'CATEGORY_CREATE',
      entityType: 'ticket_category',
      entityId: category.id,
      afterState: {
        eventId: event.id,
        name: category.name,
        seatingType: category.seatingType,
        totalQuantity: category.totalQuantity,
      },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return { category };
  });
}

export async function updateCategory(categoryId: string, body: unknown, ctx: AdminContext) {
  const input = parse(categoryUpdateSchema, body);
  return db.transaction(async (tx) => {
    const category = await repo.findCategoryById(categoryId, tx);
    if (!category) throw ApiError.notFound('Category not found');
    const event = await repo.findEventById(category.eventId, tx);
    if (!event) throw ApiError.notFound('Event not found');

    const patch: Record<string, unknown> = { ...input };

    // BR-006: seating_type immutable once sale started; quota floor = sold + locked.
    if (SALE_STARTED.includes(event.status)) {
      if (input.seatingType !== undefined) delete patch.seatingType;
    }
    if (typeof patch.totalQuantity === 'number') {
      const floor = category.totalQuantity - category.availableQuantity;
      if ((patch.totalQuantity as number) < floor) {
        throw new ApiError(422, ERROR_CODES.INSUFFICIENT_INVENTORY, `totalQuantity cannot be reduced below ${floor} (already sold/locked)`);
      }
      const delta = (patch.totalQuantity as number) - category.totalQuantity;
      if (delta !== 0) {
        patch.availableQuantity = category.availableQuantity + delta;
      }
    }

    const updated = await repo.updateCategory(categoryId, patch, tx);
    if (updated.length === 0) throw ApiError.notFound('Category not found');
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'CATEGORY_UPDATE',
      entityType: 'ticket_category',
      entityId: category.id,
      beforeState: { name: category.name, priceAmount: category.priceAmount, totalQuantity: category.totalQuantity },
      afterState: { name: updated[0]!.name, priceAmount: updated[0]!.priceAmount, totalQuantity: updated[0]!.totalQuantity },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return { category: updated[0] };
  });
}

export async function bulkGenerateSeats(eventId: string, body: unknown, ctx: AdminContext) {
  const input = parse(bulkSeatGenerateSchema, body);
  return db.transaction(async (tx) => {
    const event = await repo.findEventById(eventId, tx);
    if (!event) throw ApiError.notFound('Event not found');
    const category = await repo.findCategoryById(input.categoryId, tx);
    if (!category || category.eventId !== event.id) {
      throw ApiError.notFound('Category not found for this event');
    }
    if (category.seatingType !== 'SEATED') {
      throw new ApiError(422, ERROR_CODES.VALIDATION_ERROR, 'Seats can only be generated for SEATED categories');
    }

    const generated = [];
    for (const rowLabel of input.rows) {
      for (let n = 1; n <= input.seatsPerRow; n++) {
        generated.push({
          eventId: event.id,
          categoryId: category.id,
          section: input.section,
          rowLabel,
          seatNumber: n,
          label: `${input.section}-${rowLabel}-${n}`,
        });
      }
    }
    const inserted = await repo.insertSeats(generated, tx);

    // SEATED inventory mirrors generated seats.
    if (inserted.length > 0) {
      await repo.incrementCategoryAvailable(category.id, inserted.length, tx);
    }

    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'SEAT_BULK_GENERATE',
      entityType: 'event',
      entityId: event.id,
      afterState: {
        categoryId: category.id,
        section: input.section,
        rows: input.rows,
        seatsPerRow: input.seatsPerRow,
        insertedCount: inserted.length,
        skippedCount: generated.length - inserted.length,
      },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return {
      requested: generated.length,
      inserted: inserted.length,
      skipped: generated.length - inserted.length,
    };
  });
}

export async function updateSeatStatus(seatId: string, body: unknown, ctx: AdminContext) {
  const input = parse(seatStatusBodySchema, body);
  return db.transaction(async (tx) => {
    const updated = await repo.updateSeatStatus(seatId, input.status, tx);
    if (updated.length === 0) {
      // BR-008: only AVAILABLE <-> BLOCKED transitions are allowed for admin.
      throw new ApiError(409, ERROR_CODES.SEAT_UNAVAILABLE, 'Seat can only move between AVAILABLE and BLOCKED');
    }
    const seat = updated[0]!;
    await writeAuditLog(tx, {
      actorUserId: ctx.actorUserId,
      action: 'SEAT_STATUS_UPDATE',
      entityType: 'seat',
      entityId: seat.id,
      afterState: { status: seat.status, label: seat.label },
      requestId: ctx.requestId,
      ipAddress: ctx.ipAddress,
    });
    return {
      seat: {
        id: seat.id,
        categoryId: seat.categoryId,
        section: seat.section,
        rowLabel: seat.rowLabel,
        seatNumber: seat.seatNumber,
        label: seat.label,
        status: seat.status,
      },
    };
  });
}

export type { EventStatus };
