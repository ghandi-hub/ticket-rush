# 05 — Database Design: TicketRush

> **Document ID:** DOC-05  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation (Canonical Schema Source of Truth)  
> **Engine:** PostgreSQL 16 + Drizzle ORM (`packages/db`)  
> **Related Docs:** `ADR-002`, `ADR-004`, `08_STATE_MACHINES.md`, `10_CONCURRENCY.md`  

---

## 1. Global Database Conventions

- **Primary Keys:** Seluruh tabel menggunakan `UUID` (`gen_random_uuid()` atau `UUIDv7` dari aplikasi), kecuali `audit_logs.id` dan `outbox_events.seq` yang dapat menyertakan urutan waktu. Untuk keseragaman Drizzle, seluruh `id` bertipe `UUID PRIMARY KEY DEFAULT gen_random_uuid()`.
- **Timestamps:** Seluruh kolom waktu menggunakan `TIMESTAMPTZ` (UTC). Kolom standar: `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Monetary Values:** Seluruh harga/nominal menggunakan `BIGINT` satuan terkecil (mis. Rupiah tanpa desimal) + `currency VARCHAR(3) NOT NULL DEFAULT 'IDR'`.
- **Soft Delete Policy:**
  - Data transaksional (`reservations`, `orders`, `payments`, `tickets`, `queue_entries`, `queue_admissions`, `audit_logs`) **TIDAK BOLEH** di-hard delete maupun soft delete (dipertahankan sebagai jejak audit permanen; perubahan akhir dinyatakan lewat `status`).
  - Entitas master (`users`, `events`) mendukung `deleted_at TIMESTAMPTZ NULL` untuk penonaktifan administratif tanpa memutus *foreign key* historis.
- **Naming:** `snake_case` jamak untuk nama tabel, `snake_case` untuk nama kolom dan enum PostgreSQL.

---

## 2. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ queue_entries : joins
    users ||--o{ queue_admissions : receives
    users ||--o{ reservations : creates
    users ||--o{ orders : places
    users ||--o{ tickets : owns
    users ||--o{ notifications : receives
    users ||--o{ push_subscriptions : registers
    users ||--|| notification_preferences : configures
    users ||--o{ idempotency_keys : submits
    users ||--o{ audit_logs : performs

    events ||--o{ ticket_categories : has
    events ||--o{ seats : contains
    events ||--o{ queue_entries : queues
    events ||--o{ queue_admissions : admits
    events ||--o{ reservations : reserves
    events ||--o{ orders : generates
    events ||--o{ tickets : issues

    ticket_categories ||--o{ seats : groups
    ticket_categories ||--o{ reservation_items : booked_in
    ticket_categories ||--o{ tickets : categorizes

    queue_entries ||--o| queue_admissions : granted
    queue_admissions ||--o{ reservations : authorizes

    reservations ||--|{ reservation_items : includes
    reservations ||--o| orders : converts_to
    seats ||--o{ reservation_items : locked_by
    seats ||--o{ tickets : assigned_to

    orders ||--o{ payments : paid_by
    orders ||--o{ tickets : produces
```

---

## 3. PostgreSQL Enum Definitions

Seluruh enum berikut wajib dibuat pada migrasi pertama (`0001_enums.sql`):

```sql
CREATE TYPE user_role AS ENUM ('USER', 'ADMIN');
CREATE TYPE event_status AS ENUM ('DRAFT', 'PUBLISHED', 'QUEUE_OPEN', 'ON_SALE', 'SOLD_OUT', 'CLOSED', 'CANCELLED');
CREATE TYPE category_seating_type AS ENUM ('SEATED', 'GENERAL_ADMISSION');
CREATE TYPE seat_status AS ENUM ('AVAILABLE', 'LOCKED', 'SOLD', 'BLOCKED');
CREATE TYPE queue_entry_status AS ENUM ('WAITING', 'ADMITTED', 'EXPIRED', 'COMPLETED', 'LEFT', 'CANCELLED');
CREATE TYPE admission_status AS ENUM ('ACTIVE', 'CONSUMED', 'EXPIRED', 'REVOKED');
CREATE TYPE reservation_status AS ENUM ('ACTIVE', 'CHECKOUT_IN_PROGRESS', 'CONFIRMED', 'EXPIRED', 'CANCELLED');
CREATE TYPE order_status AS ENUM ('PENDING_PAYMENT', 'PAID', 'TICKETS_ISSUED', 'FAILED', 'CANCELLED', 'REFUNDED');
CREATE TYPE payment_status AS ENUM ('INITIATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED');
CREATE TYPE ticket_status AS ENUM ('ISSUED', 'CHECKED_IN', 'VOIDED');
CREATE TYPE idempotency_status AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED');
CREATE TYPE outbox_status AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');
CREATE TYPE notification_channel AS ENUM ('IN_APP', 'SOCKET_IO', 'WEB_PUSH', 'EMAIL');
CREATE TYPE notification_status AS ENUM ('PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED');
```

---

## 4. Table Definitions (18 Tables)

### 4.1 `users`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `email` | `VARCHAR(255)` | NO | — | Disimpan lowercase; `UNIQUE` (case-insensitive index `LOWER(email)`) |
| `full_name` | `VARCHAR(120)` | NO | — | `CHECK (char_length(trim(full_name)) >= 2)` |
| `password_hash` | `TEXT` | NO | — | Argon2id hash |
| `role` | `user_role` | NO | `'USER'` | — |
| `is_active` | `BOOLEAN` | NO | `TRUE` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `deleted_at` | `TIMESTAMPTZ` | YES | `NULL` | Soft delete |

**Indexes:** `UNIQUE INDEX idx_users_email_lower ON users (LOWER(email)) WHERE deleted_at IS NULL`.

---

### 4.2 `sessions`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `token_hash` | `CHAR(64)` | NO | — | `UNIQUE` (SHA-256 hex dari cookie `tr_session`) |
| `ip_address` | `VARCHAR(45)` | YES | `NULL` | IPv4/IPv6 |
| `user_agent` | `TEXT` | YES | `NULL` | — |
| `expires_at` | `TIMESTAMPTZ` | NO | — | — |
| `revoked_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_sessions_user_id ON sessions (user_id)`, `INDEX idx_sessions_expires_at ON sessions (expires_at)`.

---

### 4.3 `events`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `slug` | `VARCHAR(160)` | NO | — | `UNIQUE` |
| `title` | `VARCHAR(200)` | NO | — | — |
| `description` | `TEXT` | NO | `''` | — |
| `venue_name` | `VARCHAR(200)` | NO | — | — |
| `venue_address` | `TEXT` | NO | `''` | — |
| `banner_url` | `TEXT` | YES | `NULL` | — |
| `event_start_at` | `TIMESTAMPTZ` | NO | — | — |
| `event_end_at` | `TIMESTAMPTZ` | NO | — | `CHECK (event_end_at > event_start_at)` |
| `queue_open_at` | `TIMESTAMPTZ` | NO | — | — |
| `sale_start_at` | `TIMESTAMPTZ` | NO | — | `CHECK (sale_start_at >= queue_open_at)` |
| `sale_end_at` | `TIMESTAMPTZ` | NO | — | `CHECK (sale_end_at > sale_start_at)` |
| `status` | `event_status` | NO | `'DRAFT'` | — |
| `waiting_room_enabled` | `BOOLEAN` | NO | `TRUE` | — |
| `admission_rate_per_minute` | `INTEGER` | NO | `60` | `CHECK (admission_rate_per_minute >= 1 AND admission_rate_per_minute <= 10000)` |
| `max_active_admissions` | `INTEGER` | NO | `100` | `CHECK (max_active_admissions >= 1 AND max_active_admissions <= 5000)` |
| `admission_window_seconds` | `INTEGER` | NO | `900` | `CHECK (admission_window_seconds >= 60 AND admission_window_seconds <= 3600)` |
| `reservation_ttl_seconds` | `INTEGER` | NO | `600` | `CHECK (reservation_ttl_seconds >= 60 AND reservation_ttl_seconds <= 1800)` |
| `max_tickets_per_user` | `INTEGER` | NO | `4` | `CHECK (max_tickets_per_user >= 1 AND max_tickets_per_user <= 10)` |
| `last_queue_number` | `BIGINT` | NO | `0` | Counter monotonik FIFO per event (`CHECK (last_queue_number >= 0)`) |
| `created_by` | `UUID` | NO | — | `FK -> users(id)` |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `deleted_at` | `TIMESTAMPTZ` | YES | `NULL` | Soft delete |

**Indexes:** `INDEX idx_events_status_start ON events (status, event_start_at) WHERE deleted_at IS NULL`.

---

### 4.4 `ticket_categories`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `event_id` | `UUID` | NO | — | `FK -> events(id) ON DELETE CASCADE` |
| `name` | `VARCHAR(120)` | NO | — | `UNIQUE (event_id, name)` |
| `description` | `TEXT` | NO | `''` | — |
| `seating_type` | `category_seating_type` | NO | `'SEATED'` | `SEATED` atau `GENERAL_ADMISSION` |
| `price_amount` | `BIGINT` | NO | — | `CHECK (price_amount >= 0)` |
| `currency` | `VARCHAR(3)` | NO | `'IDR'` | — |
| `total_quantity` | `INTEGER` | NO | — | `CHECK (total_quantity > 0)` |
| `available_quantity` | `INTEGER` | NO | — | `CHECK (available_quantity >= 0 AND available_quantity <= total_quantity)` |
| `max_per_user` | `INTEGER` | NO | `4` | `CHECK (max_per_user >= 1)` |
| `sort_order` | `INTEGER` | NO | `0` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_categories_event_id ON ticket_categories (event_id, sort_order)`.

---

### 4.5 `seats`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `event_id` | `UUID` | NO | — | `FK -> events(id) ON DELETE CASCADE` |
| `category_id` | `UUID` | NO | — | `FK -> ticket_categories(id) ON DELETE CASCADE` |
| `section` | `VARCHAR(40)` | NO | — | Mis. `'VIP-A'` |
| `row_label` | `VARCHAR(16)` | NO | — | Mis. `'A'`, `'B'` |
| `seat_number` | `INTEGER` | NO | — | `CHECK (seat_number > 0)` |
| `label` | `VARCHAR(64)` | NO | — | Mis. `'VIP-A-A12'` |
| `status` | `seat_status` | NO | `'AVAILABLE'` | — |
| `locked_by_reservation_id` | `UUID` | YES | `NULL` | `FK -> reservations(id) ON DELETE SET NULL` |
| `locked_until` | `TIMESTAMPTZ` | YES | `NULL` | Diisi saat `status = 'LOCKED'` |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE (event_id, section, row_label, seat_number)`
- `INDEX idx_seats_event_cat_status ON seats (event_id, category_id, status)`
- `INDEX idx_seats_locked_reservation ON seats (locked_by_reservation_id) WHERE locked_by_reservation_id IS NOT NULL`

---

### 4.6 `queue_entries`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `event_id` | `UUID` | NO | — | `FK -> events(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `queue_number` | `BIGINT` | NO | — | `UNIQUE (event_id, queue_number)` |
| `queue_token` | `CHAR(64)` | NO | — | `UNIQUE` (identifier publik aman untuk status antrean) |
| `status` | `queue_entry_status` | NO | `'WAITING'` | — |
| `joined_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `last_heartbeat_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `admitted_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `completed_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `left_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE INDEX idx_queue_active_user_event ON queue_entries (event_id, user_id) WHERE status IN ('WAITING', 'ADMITTED')` (menjamin satu pengguna hanya memiliki 1 antrean aktif per event)
- `INDEX idx_queue_fifo ON queue_entries (event_id, status, queue_number ASC)`

---

### 4.7 `queue_admissions`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `queue_entry_id` | `UUID` | NO | — | `UNIQUE`, `FK -> queue_entries(id) ON DELETE CASCADE` |
| `event_id` | `UUID` | NO | — | `FK -> events(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `token_hash` | `CHAR(64)` | NO | — | `UNIQUE` (SHA-256 hex dari Admission Token) |
| `token_encrypted` | `TEXT` | YES | `NULL` | AES-256-GCM ciphertext untuk recovery saat user reconnect; di-set `NULL` saat tidak lagi `ACTIVE` |
| `status` | `admission_status` | NO | `'ACTIVE'` | — |
| `admitted_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `expires_at` | `TIMESTAMPTZ` | NO | — | — |
| `consumed_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `revoked_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:**
- `INDEX idx_admissions_event_status_exp ON queue_admissions (event_id, status, expires_at)`
- `INDEX idx_admissions_user_event ON queue_admissions (user_id, event_id, status)`

---

### 4.8 `reservations`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `event_id` | `UUID` | NO | — | `FK -> events(id)` |
| `user_id` | `UUID` | NO | — | `FK -> users(id)` |
| `admission_id` | `UUID` | YES | `NULL` | `FK -> queue_admissions(id)` (wajib non-null jika `waiting_room_enabled = true`) |
| `status` | `reservation_status` | NO | `'ACTIVE'` | — |
| `total_quantity` | `INTEGER` | NO | — | `CHECK (total_quantity > 0)` |
| `total_amount` | `BIGINT` | NO | — | `CHECK (total_amount >= 0)` |
| `currency` | `VARCHAR(3)` | NO | `'IDR'` | — |
| `expires_at` | `TIMESTAMPTZ` | NO | — | — |
| `expiring_notified_at` | `TIMESTAMPTZ` | YES | `NULL` | Mencegah pengiriman notifikasi pengingat ganda |
| `confirmed_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `cancelled_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `expired_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:**
- `INDEX idx_reservations_exp_sweep ON reservations (status, expires_at) WHERE status IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS')`
- `INDEX idx_reservations_user_event ON reservations (user_id, event_id, status)`

---

### 4.9 `reservation_items`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `reservation_id` | `UUID` | NO | — | `FK -> reservations(id) ON DELETE CASCADE` |
| `category_id` | `UUID` | NO | — | `FK -> ticket_categories(id)` |
| `seat_id` | `UUID` | YES | `NULL` | `FK -> seats(id)` (wajib non-null untuk `SEATED`, `NULL` untuk `GENERAL_ADMISSION`) |
| `quantity` | `INTEGER` | NO | `1` | `CHECK (quantity > 0)`; wajib `1` jika `seat_id IS NOT NULL` |
| `unit_price` | `BIGINT` | NO | — | `CHECK (unit_price >= 0)` |
| `subtotal_amount` | `BIGINT` | NO | — | `CHECK (subtotal_amount = unit_price * quantity)` |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE (reservation_id, seat_id)` (untuk baris `seat_id IS NOT NULL`)
- `INDEX idx_res_items_reservation ON reservation_items (reservation_id)`

---

### 4.10 `orders`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `order_number` | `VARCHAR(32)` | NO | — | `UNIQUE` (format: `ORD-YYYYMMDD-XXXXXX`) |
| `reservation_id` | `UUID` | NO | — | `UNIQUE`, `FK -> reservations(id)` |
| `event_id` | `UUID` | NO | — | `FK -> events(id)` |
| `user_id` | `UUID` | NO | — | `FK -> users(id)` |
| `status` | `order_status` | NO | `'PENDING_PAYMENT'` | — |
| `total_quantity` | `INTEGER` | NO | — | `CHECK (total_quantity > 0)` |
| `total_amount` | `BIGINT` | NO | — | `CHECK (total_amount >= 0)` |
| `currency` | `VARCHAR(3)` | NO | `'IDR'` | — |
| `paid_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `tickets_issued_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `cancelled_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `refunded_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_orders_user_created ON orders (user_id, created_at DESC)`, `INDEX idx_orders_event_status ON orders (event_id, status)`.

---

### 4.11 `payments`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `order_id` | `UUID` | NO | — | `FK -> orders(id)` |
| `user_id` | `UUID` | NO | — | `FK -> users(id)` |
| `payment_reference` | `VARCHAR(64)` | NO | — | `UNIQUE` (format: `SIM-PAY-...`) |
| `amount` | `BIGINT` | NO | — | `CHECK (amount >= 0)` |
| `currency` | `VARCHAR(3)` | NO | `'IDR'` | — |
| `simulation_mode` | `VARCHAR(32)` | NO | — | `'SUCCEEDED'`, `'FAILED'`, `'DELAYED_SUCCESS'` |
| `status` | `payment_status` | NO | `'INITIATED'` | — |
| `failure_reason` | `TEXT` | YES | `NULL` | — |
| `processed_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `refunded_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE INDEX idx_payments_one_succeeded_per_order ON payments (order_id) WHERE status = 'SUCCEEDED'` (mencegah dua pembayaran sukses untuk order yang sama)
- `INDEX idx_payments_order_id ON payments (order_id)`

---

### 4.12 `tickets`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `ticket_code` | `VARCHAR(32)` | NO | — | `UNIQUE` (format: `TKT-YYYYMMDD-XXXXXXXX`) |
| `order_id` | `UUID` | NO | — | `FK -> orders(id)` |
| `event_id` | `UUID` | NO | — | `FK -> events(id)` |
| `category_id` | `UUID` | NO | — | `FK -> ticket_categories(id)` |
| `seat_id` | `UUID` | YES | `NULL` | `FK -> seats(id)` |
| `user_id` | `UUID` | NO | — | `FK -> users(id)` |
| `item_sequence` | `INTEGER` | NO | — | Nomor urut `1..N` dalam order (`UNIQUE (order_id, item_sequence)` untuk idempotency penerbitan tiket!) |
| `attendee_name` | `VARCHAR(120)` | NO | — | Default dari `users.full_name` |
| `qr_payload` | `TEXT` | NO | — | Format: `v1:<ticket_id>:<ticket_code>:<event_id>:<hmac_sha256_hex>` |
| `status` | `ticket_status` | NO | `'ISSUED'` | — |
| `issued_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `checked_in_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `voided_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE (order_id, item_sequence)` (jaminan idempotency penerbitan tiket di level database)
- `UNIQUE INDEX idx_tickets_active_seat ON tickets (seat_id) WHERE seat_id IS NOT NULL AND status IN ('ISSUED', 'CHECKED_IN')`
- `INDEX idx_tickets_user_id ON tickets (user_id, issued_at DESC)`

---

### 4.13 `idempotency_keys`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `scope` | `VARCHAR(80)` | NO | — | Mis. `'POST:/api/v1/reservations'` |
| `idempotency_key` | `VARCHAR(64)` | NO | — | UUID v4 dari header `Idempotency-Key` |
| `request_hash` | `CHAR(64)` | NO | — | SHA-256 hex dari canonical request payload |
| `status` | `idempotency_status` | NO | `'IN_PROGRESS'` | — |
| `response_status` | `INTEGER` | YES | `NULL` | HTTP status code tersimpan |
| `response_body` | `JSONB` | YES | `NULL` | JSON response tersimpan |
| `expires_at` | `TIMESTAMPTZ` | NO | — | `NOW() + INTERVAL '24 hours'` |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Constraints & Indexes:**
- `UNIQUE (user_id, scope, idempotency_key)`
- `INDEX idx_idempotency_expires ON idempotency_keys (expires_at)`

---

### 4.14 `outbox_events`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `aggregate_type` | `VARCHAR(64)` | NO | — | Mis. `'ORDER'`, `'QUEUE_ENTRY'`, `'RESERVATION'`, `'TICKET'` |
| `aggregate_id` | `UUID` | NO | — | — |
| `event_type` | `VARCHAR(80)` | NO | — | Mis. `'order.paid'`, `'queue.admitted'`, `'ticket.issued'`, `'payment.failed'`, `'reservation.expiring'` |
| `payload` | `JSONB` | NO | — | Payload terstruktur sesuai skema Zod |
| `correlation_id` | `VARCHAR(64)` | NO | — | Untuk pelacakan log end-to-end |
| `status` | `outbox_status` | NO | `'PENDING'` | — |
| `retry_count` | `INTEGER` | NO | `0` | — |
| `next_attempt_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `published_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `last_error` | `TEXT` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_outbox_pending ON outbox_events (status, next_attempt_at, created_at ASC) WHERE status = 'PENDING'`.

---

### 4.15 `notifications`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `event_type` | `VARCHAR(64)` | NO | — | Mis. `'QUEUE_ADMITTED'`, `'RESERVATION_EXPIRING'`, `'PAYMENT_SUCCEEDED'`, `'PAYMENT_FAILED'`, `'TICKET_ISSUED'` |
| `dedupe_key` | `VARCHAR(160)` | NO | — | `UNIQUE` (mencegah duplikasi notifikasi) |
| `title` | `VARCHAR(160)` | NO | — | — |
| `body` | `TEXT` | NO | — | — |
| `action_url` | `TEXT` | YES | `NULL` | Mis. `'/events/<id>/select'` |
| `metadata` | `JSONB` | NO | `'{}'` | — |
| `status` | `notification_status` | NO | `'DELIVERED'` | Status in-app (`DELIVERED` → `READ`) |
| `read_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_notifications_user_unread ON notifications (user_id, read_at, created_at DESC)`.

---

### 4.16 `push_subscriptions`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `user_id` | `UUID` | NO | — | `FK -> users(id) ON DELETE CASCADE` |
| `endpoint` | `TEXT` | NO | — | `UNIQUE` |
| `p256dh_key` | `TEXT` | NO | — | Public encryption key browser |
| `auth_secret` | `TEXT` | NO | — | Auth secret browser |
| `user_agent` | `TEXT` | YES | `NULL` | — |
| `is_active` | `BOOLEAN` | NO | `TRUE` | Diubah `FALSE` jika push service mengembalikan `404`/`410` |
| `last_used_at` | `TIMESTAMPTZ` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_push_subs_user_active ON push_subscriptions (user_id) WHERE is_active = TRUE`.

---

### 4.17 `notification_preferences`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `user_id` | `UUID` | NO | — | `PRIMARY KEY`, `FK -> users(id) ON DELETE CASCADE` |
| `web_push_enabled` | `BOOLEAN` | NO | `TRUE` | — |
| `email_enabled` | `BOOLEAN` | NO | `TRUE` | — |
| `in_app_enabled` | `BOOLEAN` | NO | `TRUE` | — |
| `updated_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

---

### 4.18 `audit_logs`
| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `UUID` | NO | `gen_random_uuid()` | `PRIMARY KEY` |
| `actor_user_id` | `UUID` | YES | `NULL` | `FK -> users(id)` (`NULL` untuk aksi sistem/worker) |
| `action` | `VARCHAR(80)` | NO | — | Mis. `'EVENT_STATUS_CHANGED'`, `'ADMISSION_RATE_UPDATED'`, `'ORDER_REFUNDED'`, `'TICKET_CHECKED_IN'` |
| `entity_type` | `VARCHAR(64)` | NO | — | — |
| `entity_id` | `UUID` | NO | — | — |
| `before_state` | `JSONB` | YES | `NULL` | — |
| `after_state` | `JSONB` | YES | `NULL` | — |
| `request_id` | `VARCHAR(64)` | YES | `NULL` | — |
| `ip_address` | `VARCHAR(45)` | YES | `NULL` | — |
| `created_at` | `TIMESTAMPTZ` | NO | `NOW()` | — |

**Indexes:** `INDEX idx_audit_entity ON audit_logs (entity_type, entity_id, created_at DESC)`.

---

## 5. Migration Ordering

Urutan migrasi Drizzle (`packages/db/drizzle/`):
1. `0001_enums.sql` — Seluruh `CREATE TYPE ... AS ENUM`.
2. `0002_auth_and_users.sql` — `users`, `sessions`, `notification_preferences`.
3. `0003_events_and_inventory.sql` — `events`, `ticket_categories`, `seats` (tanpa FK `locked_by_reservation_id` dulu).
4. `0004_waiting_room.sql` — `queue_entries`, `queue_admissions`.
5. `0005_reservations_orders_tickets.sql` — `reservations`, `reservation_items`, `ALTER TABLE seats ADD CONSTRAINT fk_seats_locked_reservation`, `orders`, `payments`, `tickets`.
6. `0006_reliability_and_notifications.sql` — `idempotency_keys`, `outbox_events`, `notifications`, `push_subscriptions`, `audit_logs`.

---

## 6. Seed Data Specification (`packages/db/src/seed.ts`)

Skrip seed bersifat **idempoten** (`ON CONFLICT DO NOTHING`) dan membuat data awal untuk demo/pengujian:
1. **Admin User:** `admin@ticketrush.local` / password dari env `SEED_ADMIN_PASSWORD` (default dev: `AdminPass123!`), `role = 'ADMIN'`.
2. **Demo Users:** `user1@ticketrush.local` dan `user2@ticketrush.local` / `UserPass123!`, `role = 'USER'`.
3. **Sample Event 1 (On Sale with Waiting Room):** *"Neon Pulse World Tour — Jakarta"*, status `ON_SALE`, `waiting_room_enabled = true`, `admission_rate_per_minute = 60`, `max_active_admissions = 100`:
   - Category 1: `VIP Seated` (`SEATED`, `Rp 2.500.000`, `100` kursi: Section `VIP-A`, rows `A..E`, seats `1..20`).
   - Category 2: `Festival Standing` (`GENERAL_ADMISSION`, `Rp 1.250.000`, `500` tiket).
4. **Sample Event 2 (Direct Sale / Load Test Ready):** *"TechConf Indonesia 2026"*, status `ON_SALE`, `waiting_room_enabled = false`:
   - Category 1: `Regular Pass` (`GENERAL_ADMISSION`, `Rp 350.000`, `1000` tiket).

---

## 7. Transaction Boundaries Summary

| Operasi | Tabel yang Terlibat dalam 1 Transaksi DB |
| :--- | :--- |
| **Join Queue** | `events` (FOR UPDATE increment `last_queue_number`), `queue_entries` (INSERT) |
| **Batch Admission** | `events` (read config), `queue_entries` (`FOR UPDATE SKIP LOCKED` → `ADMITTED`), `queue_admissions` (INSERT), `outbox_events` (INSERT `queue.admitted`) |
| **Create Reservation** | `idempotency_keys`, `queue_admissions` (verify), `seats` atau `ticket_categories` (`FOR UPDATE`), `reservations`, `reservation_items` |
| **Checkout** | `idempotency_keys`, `reservations` (`FOR UPDATE` → `CHECKOUT_IN_PROGRESS`), `orders` (INSERT `PENDING_PAYMENT`) |
| **Payment Simulation (Succeeded)** | `idempotency_keys`, `orders` (`FOR UPDATE`), `reservations` (`FOR UPDATE`), `payments` (INSERT `SUCCEEDED`), `seats` (`SOLD`), `queue_admissions` (`CONSUMED`), `queue_entries` (`COMPLETED`), `outbox_events` (INSERT `order.paid`) |
| **Expire Reservation** | `reservations` (`FOR UPDATE SKIP LOCKED` → `EXPIRED`), `orders` (`CANCELLED` jika `PENDING_PAYMENT`), `seats` (`AVAILABLE`) atau `ticket_categories` (`+quantity`), `outbox_events` (`reservation.expired`) |
| **Issue Tickets** | `orders` (`FOR UPDATE`), `reservation_items` (read), `tickets` (INSERT `ON CONFLICT DO NOTHING`), `orders` (`TICKETS_ISSUED`), `outbox_events` (`ticket.issued`) |
| **Refund Simulation** | `orders` (`FOR UPDATE` → `REFUNDED`), `payments` (`REFUNDED`), `tickets` (`VOIDED`), `seats` (`AVAILABLE`) atau `ticket_categories` (`+quantity`), `audit_logs` |
