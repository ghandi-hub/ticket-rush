# 13 — UI/UX Specification: TicketRush

> **Document ID:** DOC-13  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Stack:** SvelteKit 2, Svelte 5 (Runes), TypeScript, Tailwind CSS v4, shadcn-svelte, TanStack Query v5, Socket.IO Client  
> **Related Docs:** `01_PRD.md`, `06_API_SPEC.md`, `12_NOTIFICATIONS.md`  

---

## 1. Global Design System & Layout Conventions

- **Shell Layout:** Top Navigation Bar (Logo TicketRush, link Events, Dashboard, Notification Bell dengan badge unread count, menu User/Admin) + Main Content Container (`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8`).
- **Svelte 5 & TanStack Query:** Seluruh state server (events, seats, reservations, orders, tickets, notifications) dikelola via `@tanstack/svelte-query`; state lokal UI menggunakan Svelte 5 Runes (`$state`, `$derived`, `$effect`).
- **Idempotency di Frontend:** Setiap aksi mutasi (`Join Queue`, `Lock Seats`, `Checkout`, `Simulate Payment`) wajib menghasilkan `crypto.randomUUID()` satu kali per niat aksi pengguna (disimpan di state tombol hingga selesai/reset) dan mengirimkannya pada header `Idempotency-Key` serta header `X-Requested-With: TicketRush`.
- **Accessibility:** Fokus keyboard jelas (`focus-visible:ring-2`), status dinamis (antrean, countdown) memakai `aria-live="polite"`, dan kontras warna memenuhi WCAG AA (`>= 4.5:1`).

---

## 2. Page-by-Page Specification (16 Pages)

### 2.1 Landing Page (`/`)
- **Purpose:** Memperkenalkan TicketRush dan menampilkan acara unggulan yang sedang buka antrean/penjualan.
- **Auth:** Public.
- **Layout & Components:** Hero section dengan CTA *"Jelajahi Event"* & badge simulasi; 3 kartu fitur utama (FIFO Waiting Room, Zero Overselling, Instant E-Ticket); Grid 3–6 Event unggulan.
- **Data:** `GET /api/v1/events?limit=6`.
- **States:** Loading (skeleton cards), Empty (*"Belum ada event tersedia"*), Error (banner + tombol Retry).
- **Responsive:** 1 kolom (mobile), 2 kolom (tablet), 3 kolom (desktop).

### 2.2 Event Listing (`/events`)
- **Purpose:** Menjelajahi, mencari, dan memfilter seluruh acara publik.
- **Auth:** Public.
- **Components:** Search input (`q`), Filter status (`ALL`, `ON_SALE`, `QUEUE_OPEN`, `PUBLISHED`, `SOLD_OUT`), Event Cards (banner, tanggal, venue, harga mulai, badge status), Pagination bar.
- **Data:** `GET /api/v1/events`.
- **States:** Loading (6 skeleton cards), Empty (*"Tidak ada event yang cocok dengan pencarian"* + tombol Reset Filter), Error.

### 2.3 Event Detail (`/events/[eventId]`)
- **Purpose:** Menampilkan detail lengkap acara, jadwal antrean/penjualan, daftar kategori beserta sisa kuota, dan tombol masuk antrean/beli.
- **Auth:** Public (aksi beli/antre mengarahkan ke `/login?redirect=...` jika belum login).
- **Components:** Event Header, Countdown ke `queue_open_at`/`sale_start_at`, Tabel Kategori Tiket (`name`, `seatingType`, `priceAmount`, `availableQuantity`), Sticky CTA Card.
- **Data:** `GET /api/v1/events/:eventId`.
- **States:** Loading, 404 Not Found, Error.

### 2.4 Login (`/login`) & 2.5 Register (`/register`)
- **Purpose:** Autentikasi akun dan pendaftaran pengguna baru.
- **Auth:** Public (redirect ke `/dashboard` jika sudah login).
- **Components:** Form `shadcn-svelte` tervalidasi Zod client-side, indikator kekuatan password pada `/register`, tombol submit dengan state disabled + spinner saat pending, alert error inline.
- **Data:** `POST /api/v1/auth/login`, `POST /api/v1/auth/register`.

### 2.6 Virtual Waiting Room (`/events/[eventId]/queue`)
- **Purpose:** Menampilkan posisi antrean FIFO secara real-time, mengaktifkan notifikasi Web Push, dan mengarahkan pengguna secara otomatis saat `ADMITTED`.
- **Auth:** `USER` / `ADMIN`.
- **Components:**
  - Queue Position Card (`#queueNumber`, `positionAhead` orang di depan, estimasi waktu tunggu, progress bar).
  - Status koneksi indikator (`Live via Socket.IO` / `Polling fallback`).
  - Banner **Aktifkan Notifikasi Browser** (dengan penjelasan keterbatasan browser/perangkat & info fallback email).
  - Banner **Aman Ditutup**: informasi bahwa posisi tersimpan di server.
  - Tombol *"Keluar dari Antrean"* (dengan modal konfirmasi).
  - Saat `ADMITTED`: modal/banner menonjol dengan countdown `admission.expiresAt` dan tombol **"Masuk ke Pemilihan Kursi"** → `/events/[eventId]/select`.
- **Data:** `POST /queue/join`, `GET /queue/status` (poll fallback tiap 5s), `POST /queue/heartbeat` (tiap 30s), Socket.IO `queue:position_updated` & `queue:admitted`.
- **States:** Joining spinner, Waiting, Admitted, Expired (*"Waktu masuk habis — Gabung ulang"*), Error reconnect banner.

### 2.7 Seat & Ticket Selection (`/events/[eventId]/select`)
- **Purpose:** Memilih kursi (`SEATED`) atau kuantitas (`GENERAL_ADMISSION`) dan membuat reservasi berbatas waktu.
- **Auth:** `USER` / `ADMIN` (wajib memiliki `admissionToken` aktif jika `waitingRoomEnabled = true`, jika tidak redirect ke `/events/[eventId]/queue`).
- **Components:**
  - Admission Countdown Bar di bagian atas.
  - Tab/Selector Kategori Tiket.
  - **Seat Map Grid** (untuk `SEATED`): dikelompokkan per `section` dan `row_label`; legenda warna (`AVAILABLE`: hijau/outline, `SELECTED`: biru/primary, `LOCKED`: kuning/disabled, `SOLD`: abu-abu/disabled, `BLOCKED`: silang).
  - **Quantity Stepper** (untuk `GENERAL_ADMISSION`): batas `1..min(maxPerUser, maxTicketsPerUser)`.
  - Sticky Summary Drawer/Sidebar: daftar kursi terpilih, subtotal, total, tombol **"Kunci Kursi & Lanjut Checkout"**.
- **Data:** `GET /events/:id`, `GET /events/:id/seats`, Socket.IO `seat:status_changed`, `POST /reservations`.
- **Error States:** Jika `409 SEAT_ALREADY_LOCKED`, highlight kursi yang gagal dengan warna merah, refresh peta kursi otomatis, dan tampilkan toast jelas.

### 2.8 Checkout (`/checkout/[reservationId]`)
- **Purpose:** Meninjau rincian tiket terkunci, memantau sisa waktu reservasi, dan mengonfirmasi pembuatan order.
- **Auth:** `USER` (pemilik) / `ADMIN`.
- **Components:** Countdown Timer (`expiresAt`, berubah merah saat `< 2 menit`), Ringkasan Event & Kursi/Kategori, Rincian Harga (`totalAmount`), Tombol **"Lanjut ke Simulasi Pembayaran"** (`POST /orders/checkout`), Tombol **"Batalkan Reservasi"** (`DELETE /reservations/:id`).
- **States:** Loading, Expired State (*"Waktu reservasi habis, kursi telah dilepaskan"* + link kembali ke event), Error.

### 2.9 Payment Simulation (`/payment/[orderId]`)
- **Purpose:** Mensimulasikan pembayaran secara eksplisit tanpa payment gateway nyata.
- **Auth:** `USER` (pemilik) / `ADMIN`.
- **Components:** Banner jelas *"MODE SIMULASI — Tidak Ada Transaksi Uang Nyata"*, Ringkasan Order (`orderNumber`, `totalAmount`, sisa waktu reservasi), 3 Tombol Simulasi:
  1. **Simulate Payment Success** (`SUCCEEDED`)
  2. **Simulate Delayed Success (3s)** (`DELAYED_SUCCESS` — untuk menguji idempotency/loading)
  3. **Simulate Payment Failure** (`FAILED`)
  - Tombol **"Batalkan Order"** (`POST /orders/:id/cancel`).
- **Interactions:** Saat `SUCCEEDED`, tampilkan status *"Pembayaran Berhasil — Menerbitkan E-Ticket..."*, dengarkan Socket.IO `order:tickets_issued` (atau poll `GET /orders/:id` tiap 2s), lalu arahkan ke `/tickets?orderId=...`.

### 2.10 E-Ticket Page (`/tickets` & `/tickets/[ticketId]`)
- **Purpose:** Menampilkan daftar e-ticket dan tampilan detail tiket individual lengkap dengan QR Code.
- **Auth:** `USER` (pemilik) / `ADMIN`.
- **Components:** Kartu E-Ticket (Nama Event, Jadwal, Venue, Kategori, Kursi/GA, `ticketCode`, badge status `ISSUED`/`CHECKED_IN`/`VOIDED`, QR Code SVG/Canvas dari `qrPayload`), Tombol **Cetak / Unduh** (`window.print()` dengan `@media print` bersih + link `/download?format=json`).
- **States:** Loading, Empty (*"Anda belum memiliki e-ticket"*), Voided Banner.

### 2.11 User Dashboard (`/dashboard`)
- **Purpose:** Pusat ringkasan pesanan, reservasi aktif, dan e-ticket milik pengguna.
- **Auth:** `USER` / `ADMIN`.
- **Components:** Tab *Reservasi Aktif* (dengan countdown & link lanjut), *Riwayat Order*, *E-Ticket Saya*, dan ringkasan profil.
- **Data:** `GET /api/v1/orders`, `GET /api/v1/tickets`.

### 2.12 Notification Center (`/notifications`)
- **Purpose:** Melihat seluruh notifikasi in-app dan mengatur preferensi Web Push & Email.
- **Auth:** `USER` / `ADMIN`.
- **Components:** Daftar notifikasi (filter *Semua* / *Belum Dibaca*), tombol *"Tandai Semua Dibaca"*, panel **Pengaturan Notifikasi** (Toggle Email, Toggle Web Push, tombol *Subscribe/Unsubscribe* perangkat ini + indikator status izin browser).
- **Data:** `GET /notifications`, `PATCH /notifications/*/read`, `GET/PUT /notifications/preferences`, `POST/DELETE /notifications/push/*`.

### 2.13 Admin Dashboard (`/admin`)
- **Purpose:** Ringkasan operasional platform untuk administrator.
- **Auth:** `ADMIN` only (non-admin diarahkan ke `/` dengan toast `403`).
- **Components:** KPI Cards (Total Event Aktif, Total Antrean `WAITING`, Active Reservations, Total Orders `PAID`, Status PG/Redis), Quick Links ke Event Management, Ticket Management, Monitoring, dan Audit Logs.
- **Data:** `GET /api/v1/admin/monitoring/overview`.

### 2.14 Admin Event Management (`/admin/events` & `/admin/events/[eventId]`)
- **Purpose:** Membuat/mengedit event, mengelola kategori, bulk-generate kursi, mengontrol transisi status event, dan mengatur parameter Waiting Room secara real-time.
- **Auth:** `ADMIN` only.
- **Components:** Form CRUD Event, State Transition Action Bar (hanya menampilkan tombol transisi valid sesuai `08_STATE_MACHINES.md`), Panel Kategori & Bulk Seat Generator (`section`, `rows`, `seatsPerRow`), Live Queue Control Panel (`admissionRatePerMinute`, `maxActiveAdmissions`, statistik antrean real-time).

### 2.15 Admin Ticket & Order Management (`/admin/tickets`)
- **Purpose:** Memantau order global, menjalankan simulasi refund, dan melakukan check-in tiket.
- **Auth:** `ADMIN` only.
- **Components:** Tabel Order dengan filter status/event, tombol **Simulate Refund** (modal input `reason`), panel **Ticket Check-in** (input `ticketId`/`ticketCode` atau scan QR), dan tab **Audit Logs**.

### 2.16 Admin Monitoring Dashboard (`/admin/monitoring`)
- **Purpose:** Menampilkan kesehatan infrastruktur real-time dan tautan langsung ke Grafana.
- **Auth:** `ADMIN` only.
- **Components:** Kartu kesehatan layanan (`API`, `Worker`, `Scheduler`, `PostgreSQL`, `Redis`), Tabel panjang antrean BullMQ per queue + jumlah job `failed`/`DLQ`, tombol **"Buka Grafana Dashboard"** (`/grafana`).
- **Data:** `GET /api/v1/admin/monitoring/overview` (auto-refresh 10s).
