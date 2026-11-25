# 10 — Concurrency & Transaction Design: TicketRush

> **Document ID:** DOC-10  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation (Critical Engineering Specification)  
> **Related Docs:** `ADR-002`, `ADR-004`, `ADR-006`, `ADR-007`, `05_DATABASE.md`, `15_TEST_PLAN.md`  

---

Dokumen ini memberikan spesifikasi implementasi eksak (bukan sekadar teori) untuk mencegah *race condition*, *overselling*, *double booking*, *deadlock*, dan transaksi ganda. AI Coding Agent **wajib** mengikuti langkah-langkah dan pseudocode di bawah ini secara persis.

---

## 1. Threat Matrix: Race Conditions & Mitigations

| Skenario Race Condition | Risiko Tanpa Mitigasi | Mekanisme Mitigasi Wajib di TicketRush |
| :--- | :--- | :--- |
| 100 user memperebutkan 1 tiket terakhir (`GENERAL_ADMISSION`) | `available_quantity` menjadi negatif / overselling | `SELECT ... FROM ticket_categories WHERE id = $1 FOR UPDATE` + `CHECK (available_quantity >= 0)` |
| 2 user memilih kursi yang sama (`SEATED`) secara bersamaan | Double booking pada 1 kursi | `SELECT ... FROM seats WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE` + status guard `status = 'AVAILABLE'` |
| User A mengunci `[Seat-1, Seat-2]` dan User B mengunci `[Seat-2, Seat-1]` bersamaan | PostgreSQL Deadlock (`40P01`) | **Deterministic Lock Ordering:** selalu sort `seatIds` ascending sebelum `FOR UPDATE` + `lock_timeout = '3000ms'` |
| User klik tombol Checkout / Pay dua kali dalam 50 ms | Order ganda / pembayaran ganda | `idempotency_keys` (`UNIQUE (user_id, scope, idempotency_key)`) + `UNIQUE (reservation_id)` pada `orders` + partial unique index pada `payments` |
| Worker `expire-reservation` berjalan bersamaan dengan `POST /payments/simulate` | Reservasi kedaluwarsa tapi pembayaran tetap sukses | Kedua operasi wajib mengunci baris `reservations` dengan `SELECT ... FOR UPDATE` dan memeriksa `status` + `expires_at > NOW()` |
| Worker `issue-tickets` mengeksekusi job yang sama 2 kali | E-ticket duplikat untuk 1 order | `UNIQUE (order_id, item_sequence)` + `INSERT ... ON CONFLICT DO NOTHING` + lock `orders FOR UPDATE` |
| 2 instance `admit-batch` berjalan bersamaan | User yang sama di-admit 2 kali | `SELECT ... FROM queue_entries ... FOR UPDATE SKIP LOCKED` + `UNIQUE (queue_entry_id)` pada `queue_admissions` |

---

## 2. Transaction Isolation, Lock Timeout & Deadlock Prevention

1. **Isolation Level:** Seluruh transaksi menggunakan default PostgreSQL **`READ COMMITTED`**. (Dipadukan dengan `SELECT ... FOR UPDATE`, `READ COMMITTED` memastikan transaksi kedua selalu membaca versi baris terbaru yang sudah di-commit oleh transaksi pertama setelah lock dilepaskan, tanpa memicu kegagalan serialisasi massal.)
2. **Lock Timeout & Statement Timeout:** Di awal setiap transaksi kritis, eksekusi:
   ```sql
   SET LOCAL lock_timeout = '3000ms';
   SET LOCAL statement_timeout = '8000ms';
   ```
   Jika PostgreSQL melempar error `55P03` (`lock_not_available`), API mengembalikan `503 Service Unavailable` dengan `code: "LOCK_TIMEOUT"` (klien boleh retry dengan `Idempotency-Key` sama).
3. **Deadlock Prevention (Canonical Lock Order):**
   Apabila sebuah transaksi perlu mengunci lebih dari satu tabel, urutan penguncian **WAJIB** selalu:
   `idempotency_keys` → `events` → `queue_entries` → `queue_admissions` → `reservations` → `orders` → `ticket_categories` (urut `id ASC`) → `seats` (urut `id ASC`).
   Urutan global yang seragam ini secara matematis menghilangkan *circular wait*.
4. **Deadlock Retry Helper:** Untuk error `40P01` (`deadlock_detected`) yang tak terduga, gunakan helper `withDeadlockRetry(fn, maxRetries = 2)` dengan jitter `50–150 ms` hanya untuk transaksi yang belum mengembalikan respons ke klien.

---

## 3. Exact Algorithm: Create Reservation (`POST /api/v1/reservations`)

```typescript
// Pseudocode implementasi wajib untuk reservations.service.ts
async function createReservation(ctx: {
  userId: string;
  idempotencyKey: string;
  admissionToken?: string;
  body: CreateReservationInput;
}) {
  const scope = 'POST:/api/v1/reservations';
  const requestHash = sha256Canonical({ method: 'POST', path: '/api/v1/reservations', body: ctx.body });

  // Step 1: Acquire idempotency slot (di luar transaksi utama agar IN_PROGRESS langsung terlihat request paralel)
  const idem = await idempotencyService.acquireOrReplay(ctx.userId, scope, ctx.idempotencyKey, requestHash);
  if (idem.type === 'REPLAY') return idem.response;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '3000ms'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '8000ms'`);

      // Step 2: Ambil & validasi event
      const event = await getEventOrThrow(tx, ctx.body.eventId);
      if (event.status !== 'ON_SALE') throw new DomainError(422, 'INVALID_STATE_TRANSITION', 'Event is not on sale');

      // Step 3: Validasi Admission Gate (BR-015)
      let admissionId: string | null = null;
      if (event.waitingRoomEnabled) {
        if (!ctx.admissionToken) throw new DomainError(403, 'ADMISSION_REQUIRED', 'Admission token required');
        const tokenHash = sha256Hex(ctx.admissionToken);
        const admission = await tx.query.queueAdmissions.findFirst({
          where: and(
            eq(queueAdmissions.tokenHash, tokenHash),
            eq(queueAdmissions.userId, ctx.userId),
            eq(queueAdmissions.eventId, event.id),
            eq(queueAdmissions.status, 'ACTIVE'),
            gt(queueAdmissions.expiresAt, sql`NOW()`)
          )
        });
        if (!admission) throw new DomainError(403, 'ADMISSION_INVALID', 'Invalid or expired admission token');
        admissionId = admission.id;
      }

      // Step 4: Hitung total tiket yang diminta & cek batas per user (BR-014)
      // Kunci user-level advisory lock per (userId, eventId) agar 2 reservasi paralel dari user yg sama tidak menembus cap
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.userId + ':' + event.id}))`);
      const existingCount = await countUserActiveAndIssuedTickets(tx, ctx.userId, event.id);
      const requestedCount = computeRequestedTotalQuantity(ctx.body.items);
      if (existingCount + requestedCount > event.maxTicketsPerUser) {
        throw new DomainError(422, 'USER_TICKET_LIMIT_EXCEEDED', 'Exceeds max tickets per user');
      }

      // Step 5: Urutkan categoryIds ASC & seatIds ASC (Deadlock Prevention)
      const sortedCategoryIds = [...new Set(ctx.body.items.map(i => i.categoryId))].sort();
      const lockedCategories = await tx
        .select()
        .from(ticketCategories)
        .where(and(eq(ticketCategories.eventId, event.id), inArray(ticketCategories.id, sortedCategoryIds)))
        .orderBy(asc(ticketCategories.id))
        .for('update');

      if (lockedCategories.length !== sortedCategoryIds.length) {
        throw new DomainError(404, 'NOT_FOUND', 'One or more ticket categories not found');
      }

      const categoryMap = new Map(lockedCategories.map(c => [c.id, c]));
      const allRequestedSeatIds = ctx.body.items.flatMap(i => i.seatIds ?? []).sort();

      // Step 6: Jika ada SEATED items, kunci seluruh kursi berurutan ASC
      let lockedSeats: Seat[] = [];
      if (allRequestedSeatIds.length > 0) {
        lockedSeats = await tx
          .select()
          .from(seats)
          .where(and(eq(seats.eventId, event.id), inArray(seats.id, allRequestedSeatIds)))
          .orderBy(asc(seats.id))
          .for('update');

        if (lockedSeats.length !== allRequestedSeatIds.length) {
          throw new DomainError(404, 'NOT_FOUND', 'One or more seats not found');
        }
        const unavailable = lockedSeats.filter(s => s.status !== 'AVAILABLE');
        if (unavailable.length > 0) {
          throw new DomainError(409, 'SEAT_ALREADY_LOCKED', 'Selected seats unavailable', {
            unavailableSeatIds: unavailable.map(s => s.id),
          });
        }
      }

      // Step 7: Verifikasi available_quantity tiap kategori & hitung total_amount di server (BR-020)
      let totalAmount = 0n;
      for (const item of ctx.body.items) {
        const cat = categoryMap.get(item.categoryId)!;
        const qty = cat.seatingType === 'SEATED' ? (item.seatIds?.length ?? 0) : (item.quantity ?? 0);
        if (cat.availableQuantity < qty) {
          throw new DomainError(409, 'INSUFFICIENT_INVENTORY', `Insufficient tickets for ${cat.name}`);
        }
        totalAmount += BigInt(cat.priceAmount) * BigInt(qty);
      }

      // Step 8: Insert reservations & reservation_items, update seats & ticket_categories
      const expiresAt = new Date(Date.now() + event.reservationTtlSeconds * 1000);
      const [reservation] = await tx.insert(reservations).values({
        eventId: event.id,
        userId: ctx.userId,
        admissionId,
        status: 'ACTIVE',
        totalQuantity: requestedCount,
        totalAmount: Number(totalAmount),
        currency: 'IDR',
        expiresAt,
      }).returning();

      // Insert reservation_items + update seats -> LOCKED + decrement available_quantity
      await persistItemsAndLockInventory(tx, reservation.id, expiresAt, ctx.body.items, categoryMap);

      // Step 9: Insert Transactional Outbox event untuk penjadwalan expire-reservation
      await insertOutboxEvent(tx, {
        aggregateType: 'RESERVATION',
        aggregateId: reservation.id,
        eventType: 'reservation.created',
        payload: { reservationId: reservation.id, eventId: event.id, userId: ctx.userId, expiresAt: expiresAt.toISOString() },
        correlationId: ctx.correlationId,
      });

      return reservation;
    });

    // Step 10: Simpan respons idempotency COMPLETED
    const response = { statusCode: 201, body: { success: true, data: { reservation: result } } };
    await idempotencyService.complete(ctx.userId, scope, ctx.idempotencyKey, response);
    return response;
  } catch (err) {
    // Jika error 4xx deterministik, bisa hapus key agar user bisa perbaiki input, atau simpan sesuai policy;
    // Untuk error 5xx / 409 lock, WAJIB hapus/mark FAILED agar retry aman.
    await idempotencyService.releaseOnFailure(ctx.userId, scope, ctx.idempotencyKey);
    throw err;
  }
}
```

---

## 4. Exact Algorithm: Payment Simulation vs Reservation Expiration Race

Kedua operasi ini berpotensi berjalan pada milidetik yang sama (ketika user klik **Pay** tepat di detik terakhir sebelum `expires_at`).

### 4.1 `POST /api/v1/payments/simulate`
```typescript
await db.transaction(async (tx) => {
  await tx.execute(sql`SET LOCAL lock_timeout = '3000ms'`);

  // Kunci reservation DAHULU (sesuai Canonical Lock Order), lalu order
  const order = await findOrderById(tx, orderId);
  const [reservation] = await tx.select().from(reservations)
    .where(eq(reservations.id, order.reservationId))
    .for('update');
  const [lockedOrder] = await tx.select().from(orders)
    .where(eq(orders.id, order.id))
    .for('update');

  // Guard ketat
  if (lockedOrder.status !== 'PENDING_PAYMENT') {
    throw new DomainError(422, 'INVALID_STATE_TRANSITION', 'Order is not pending payment');
  }
  if (reservation.status !== 'CHECKOUT_IN_PROGRESS' || reservation.expiresAt <= new Date()) {
    throw new DomainError(422, 'RESERVATION_EXPIRED', 'Reservation has expired');
  }

  if (simulationMode === 'FAILED') {
    const [payment] = await tx.insert(payments).values({
      orderId: lockedOrder.id, userId, paymentReference: generatePayRef(),
      amount: lockedOrder.totalAmount, simulationMode, status: 'FAILED',
      failureReason: 'Simulated payment decline', processedAt: new Date()
    }).returning();
    await insertOutboxEvent(tx, { aggregateType: 'ORDER', aggregateId: lockedOrder.id, eventType: 'payment.failed', payload: { orderId: lockedOrder.id, userId, paymentId: payment.id } });
    return { payment, orderStatus: 'PENDING_PAYMENT' };
  }

  // SUCCEEDED
  const [payment] = await tx.insert(payments).values({
    orderId: lockedOrder.id, userId, paymentReference: generatePayRef(),
    amount: lockedOrder.totalAmount, simulationMode, status: 'SUCCEEDED', processedAt: new Date()
  }).returning();

  await tx.update(orders).set({ status: 'PAID', paidAt: new Date(), updatedAt: new Date() }).where(eq(orders.id, lockedOrder.id));
  await tx.update(reservations).set({ status: 'CONFIRMED', confirmedAt: new Date(), updatedAt: new Date() }).where(eq(reservations.id, reservation.id));
  await tx.update(seats).set({ status: 'SOLD', lockedUntil: null, updatedAt: new Date() }).where(eq(seats.lockedByReservationId, reservation.id));

  if (reservation.admissionId) {
    const [adm] = await tx.update(queueAdmissions)
      .set({ status: 'CONSUMED', consumedAt: new Date(), tokenEncrypted: null, updatedAt: new Date() })
      .where(eq(queueAdmissions.id, reservation.admissionId))
      .returning();
    if (adm) {
      await tx.update(queueEntries)
        .set({ status: 'COMPLETED', completedAt: new Date(), updatedAt: new Date() })
        .where(eq(queueEntries.id, adm.queueEntryId));
    }
  }

  await insertOutboxEvent(tx, {
    aggregateType: 'ORDER',
    aggregateId: lockedOrder.id,
    eventType: 'order.paid',
    payload: { orderId: lockedOrder.id, eventId: lockedOrder.eventId, userId },
  });
});
```
> **Catatan untuk `DELAYED_SUCCESS`:** Delay `3000 ms` (`await sleep(3000)`) **WAJIB** dilakukan **SEBELUM** membuka transaksi PostgreSQL (`db.transaction`) agar tidak menahan database row lock selama 3 detik!

### 4.2 Worker `expire-reservation` / `cleanup-expired-reservations`
```sql
-- Di dalam transaksi worker:
SELECT id, event_id, user_id, status, expires_at
FROM reservations
WHERE status IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS')
  AND expires_at <= NOW()
ORDER BY expires_at ASC
LIMIT 50
FOR UPDATE SKIP LOCKED;
```
Untuk setiap reservasi yang terkunci:
1. Update `reservations SET status = 'EXPIRED', expired_at = NOW()`.
2. Update `orders SET status = 'CANCELLED', cancelled_at = NOW() WHERE reservation_id = $resId AND status = 'PENDING_PAYMENT'`.
3. Ambil semua `reservation_items` milik reservasi tersebut, kunci `ticket_categories` (`ORDER BY id ASC FOR UPDATE`) dan `seats` (`ORDER BY id ASC FOR UPDATE`).
4. Update `seats SET status = 'AVAILABLE', locked_by_reservation_id = NULL, locked_until = NULL WHERE locked_by_reservation_id = $resId AND status = 'LOCKED'`.
5. Update `ticket_categories SET available_quantity = available_quantity + $qty` per kategori.
6. Insert `outbox_events` (`reservation.expired`).

Karena kedua proses mengunci baris `reservations` yang sama dengan `FOR UPDATE`, mustahil terjadi kondisi di mana pembayaran sukses sekaligus reservasi kedaluwarsa.

---

## 5. Exact Algorithm: Idempotency Middleware (`idempotency.service.ts`)

```typescript
async function acquireOrReplay(userId: string, scope: string, key: string, requestHash: string) {
  // 1. Coba INSERT baris IN_PROGRESS
  const inserted = await db.insert(idempotencyKeys).values({
    userId, scope, idempotencyKey: key, requestHash,
    status: 'IN_PROGRESS',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  }).onConflictDoNothing().returning();

  if (inserted.length === 1) {
    return { type: 'ACQUIRED' as const };
  }

  // 2. Jika sudah ada, baca baris existing
  const existing = await db.query.idempotencyKeys.findFirst({
    where: and(
      eq(idempotencyKeys.userId, userId),
      eq(idempotencyKeys.scope, scope),
      eq(idempotencyKeys.idempotencyKey, key)
    )
  });

  if (!existing) throw new DomainError(409, 'IDEMPOTENCY_CONFLICT', 'Please retry');
  if (existing.requestHash !== requestHash) {
    throw new DomainError(422, 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency-Key reused with different payload');
  }
  if (existing.status === 'IN_PROGRESS') {
    throw new DomainError(409, 'IDEMPOTENCY_CONFLICT', 'Request with this Idempotency-Key is currently being processed');
  }
  if (existing.status === 'COMPLETED') {
    return {
      type: 'REPLAY' as const,
      response: { statusCode: existing.responseStatus!, body: existing.responseBody },
    };
  }
  // Jika status FAILED (dari crash sebelumnya), izinkan takeover
  await db.update(idempotencyKeys)
    .set({ status: 'IN_PROGRESS', updatedAt: new Date() })
    .where(and(eq(idempotencyKeys.id, existing.id), eq(idempotencyKeys.status, 'FAILED')));
  return { type: 'ACQUIRED' as const };
}
```

---

## 6. Exact Algorithm: Idempotent E-Ticket Issuance (`issue-tickets` worker)

```typescript
await db.transaction(async (tx) => {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
  if (!order) return; // permanent no-op
  if (order.status === 'TICKETS_ISSUED' || order.status === 'REFUNDED') return; // sudah selesai (idempoten)
  if (order.status !== 'PAID') throw new Error(`Unexpected order status ${order.status}`);

  const items = await tx.select().from(reservationItems)
    .where(eq(reservationItems.reservationId, order.reservationId))
    .orderBy(asc(reservationItems.id));

  const user = await tx.query.users.findFirst({ where: eq(users.id, order.userId) });
  let seq = 1;
  const rowsToInsert = [];

  for (const item of items) {
    for (let i = 0; i < item.quantity; i++) {
      const ticketId = randomUUID();
      const ticketCode = generateTicketCode(); // TKT-YYYYMMDD-XXXXXXXX
      const qrPayload = signTicketQrPayload(ticketId, ticketCode, order.eventId);
      rowsToInsert.push({
        id: ticketId, ticketCode, orderId: order.id, eventId: order.eventId,
        categoryId: item.categoryId, seatId: item.seatId, userId: order.userId,
        itemSequence: seq++, attendeeName: user!.fullName, qrPayload, status: 'ISSUED',
      });
    }
  }

  // ON CONFLICT (order_id, item_sequence) DO NOTHING menjamin tidak ada tiket ganda
  await tx.insert(tickets).values(rowsToInsert).onConflictDoNothing({
    target: [tickets.orderId, tickets.itemSequence],
  });

  await tx.update(orders)
    .set({ status: 'TICKETS_ISSUED', ticketsIssuedAt: new Date(), updatedAt: new Date() })
    .where(eq(orders.id, order.id));

  await insertOutboxEvent(tx, {
    aggregateType: 'ORDER', aggregateId: order.id, eventType: 'ticket.issued',
    payload: { orderId: order.id, orderNumber: order.orderNumber, userId: order.userId, ticketCount: rowsToInsert.length },
  });
});
```
