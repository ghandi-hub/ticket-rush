# 01 — Product Requirements Document (PRD): TicketRush

> **Document ID:** DOC-01  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `00_PROJECT_OVERVIEW.md`, `02_SRS.md`, `07_BUSINESS_RULES.md`, `13_UI_UX_SPEC.md`  

---

## 1. Product Overview

**TicketRush** adalah aplikasi web simulasi penjualan tiket berkonkurensi tinggi (*high-concurrency ticketing*). Produk ini memungkinkan penyelenggara acara (`ADMIN`) memublikasikan acara, mengatur kuota/kursi, dan mengaktifkan *Virtual Waiting Room* berbasis FIFO; sementara pembeli (`USER`) dapat mengantre dengan adil, menerima notifikasi saat giliran tiba, mengunci kursi sementara, menyelesaikan simulasi pembayaran, dan memperoleh e-ticket elektronik.

---

## 2. Business Objectives

1. **Fairness under Load:** Memastikan pengguna dilayani sesuai urutan kedatangan (FIFO) saat trafik melebihi kapasitas pemrosesan transaksi simultan.
2. **Inventory Integrity:** Memastikan jumlah tiket terjual tidak pernah melebihi kapasitas kategori dan tidak ada kursi yang terjual ganda.
3. **Resilient User Experience:** Pengguna tidak kehilangan posisi antrean ketika berpindah aplikasi, kehilangan koneksi sementara, atau menutup browser.
4. **Operational Visibility:** Administrator dapat memantau kesehatan sistem, panjang antrean, tingkat keberhasilan transaksi, dan mengatur *admission rate* secara *real-time*.
5. **Verifiable Engineering Portfolio:** Menyediakan bukti teknis terukur (test suite, k6 load tests, Grafana dashboards) atas kemampuan menangani konkurensi tinggi.

---

## 3. User Roles & Permissions Matrix

| Fitur / Aksi | Guest | `USER` | `ADMIN` |
| :--- | :---: | :---: | :---: |
| Melihat daftar & detail event publik | Ya | Ya | Ya |
| Registrasi & Login | Ya | Ya (Logout) | Ya (Logout) |
| Bergabung & melihat posisi Waiting Room | Tidak | Ya | Ya |
| Memilih kursi / kategori & membuat Reservasi (memerlukan Admission aktif) | Tidak | Ya | Ya |
| Melakukan Checkout & Simulasi Pembayaran | Tidak | Ya (milik sendiri) | Ya (milik sendiri) |
| Melihat & mengunduh E-Ticket | Tidak | Ya (milik sendiri) | Ya (semua via Admin) |
| Mengelola Notification Center & preferensi Push/Email | Tidak | Ya | Ya |
| CRUD Event, Kategori Tiket, & Peta Kursi | Tidak | Tidak | Ya |
| Mengubah Status Event & Konfigurasi Admission Rate | Tidak | Tidak | Ya |
| Melihat Daftar Order Global & Audit Log | Tidak | Tidak | Ya |
| Melakukan Check-in E-Ticket | Tidak | Tidak | Ya |
| Mengakses Admin Monitoring Dashboard & Grafana | Tidak | Tidak | Ya |

---

## 4. Feature Descriptions & Functional Scope

### F-01: Authentication & Account Management
- Pengguna dapat mendaftar menggunakan `full_name`, `email`, dan `password`.
- Pengguna dapat login dan logout dengan sesi aman berbasis *HttpOnly cookie*.
- Pengguna dapat melihat profil dan riwayat pesanan/tiket di User Dashboard.

### F-02: Event Discovery & Catalog
- Halaman katalog menampilkan event dengan filter status (`ON_SALE`, `QUEUE_OPEN`, `PUBLISHED`, `SOLD_OUT`), pencarian judul/lokasi, dan pengurutan berdasarkan tanggal acara.
- Halaman detail event menampilkan deskripsi, lokasi, jadwal pembukaan antrean, jadwal penjualan, daftar kategori tiket beserta harga dan sisa ketersediaan, serta tombol aksi dinamis (*Join Waiting Room*, *Buy Tickets*, atau *Sold Out*).

### F-03: Virtual Waiting Room (FIFO)
- Ketika event berstatus `QUEUE_OPEN` atau `ON_SALE` dengan *waiting room* aktif, pengguna masuk ke antrean FIFO.
- Sistem memberikan `queue_number` berurutan, `queue_token`, posisi antrean saat ini (`position_ahead`), dan estimasi waktu tunggu.
- Posisi tersimpan di PostgreSQL dan disinkronkan ke Redis sehingga pengguna dapat menutup halaman lalu kembali tanpa kehilangan posisi.
- Sistem mempromosikan pengguna dari `WAITING` ke `ADMITTED` secara berkala sesuai `admission_rate_per_minute` dan menerbitkan *Admission Token* yang berlaku selama `admission_window_seconds` (default `900` detik / 15 menit).
- Akses ke endpoint reservasi wajib memvalidasi *Admission Token* aktif (mencegah *queue bypass*).

### F-04: Seat Selection & Inventory Locking
- Mendukung dua tipe kategori:
  1. **`SEATED`**: Peta kursi interaktif per *section* dan *row* menampilkan status `AVAILABLE`, `LOCKED`, `SOLD`, `BLOCKED`.
  2. **`GENERAL_ADMISSION`**: Pemilihan kuantitas tiket tanpa nomor kursi (berdasarkan `available_quantity`).
- Saat pengguna mengonfirmasi pilihan, sistem membuat `Reservation` dengan masa berlaku `reservation_ttl_seconds` (default `600` detik / 10 menit), mengunci kursi/inventori secara atomik di PostgreSQL, dan menampilkan *countdown timer*.

### F-05: Checkout & Payment Simulation
- Pengguna meninjau ringkasan reservasi, mengonfirmasi checkout untuk membuat `Order` (`PENDING_PAYMENT`), dan diarahkan ke halaman Simulasi Pembayaran.
- Halaman Simulasi Pembayaran menyediakan kontrol simulasi:
  - **Simulate Success:** Pembayaran berhasil (`SUCCEEDED`), order menjadi `PAID`, memicu penerbitan e-ticket asinkron.
  - **Simulate Failure:** Pembayaran gagal (`FAILED`), pengguna dapat mencoba ulang selama reservasi masih aktif (`expires_at > NOW()`).
  - **Simulate Delayed Success (3s):** Menguji kondisi *loading* dan *idempotency* saat pengguna menekan tombol ganda.
- Pengguna dapat membatalkan reservasi/order sebelum pembayaran berhasil; kursi/kuota langsung dilepaskan kembali ke `AVAILABLE`.

### F-06: Asynchronous E-Ticket Issuance
- Setelah pembayaran berhasil (`PAID`), sistem mencatat event ke `outbox_events`, lalu *worker* menerbitkan satu baris `tickets` untuk setiap tiket yang dibeli.
- Setiap tiket memiliki `ticket_code` unik (`TKT-YYYYMMDD-XXXXXX`) dan `qr_payload` yang ditandatangani HMAC-SHA256.
- Pengguna dapat melihat e-ticket pada halaman khusus dan mencetak/mengunduh versi *print-friendly*.

### F-07: Multi-Channel Notification System
- Kanal yang didukung: **In-App Notification Center**, **Socket.IO Real-time Toast**, **Web Push API (Service Worker)**, dan **Email (Nodemailer)**.
- Event notifikasi utama: giliran masuk antrean (`QUEUE_ADMITTED`), pengingat reservasi hampir habis (`RESERVATION_EXPIRING`), pembayaran berhasil (`PAYMENT_SUCCEEDED`), pembayaran gagal (`PAYMENT_FAILED`), dan e-ticket terbit (`TICKET_ISSUED`).
- Pengguna dapat mengatur preferensi kanal (aktif/nonaktif Web Push dan Email) serta mencabut langganan push kapan saja.

### F-08: Admin Dashboard & Event Management
- Admin dapat membuat dan mengedit Event, menambahkan Ticket Categories, melakukan *bulk generate* kursi (`section`, `rows`, `seats_per_row`), mengubah status kursi (`BLOCKED`/`AVAILABLE`), serta mengelola transisi status event (`DRAFT` → `PUBLISHED` → `QUEUE_OPEN` → `ON_SALE` → `CLOSED`).
- Admin dapat mengubah `admission_rate_per_minute` dan `max_active_admissions` secara langsung saat penjualan berlangsung.
- Admin dapat melihat statistik antrean, daftar order, melakukan simulasi *refund*, melakukan *check-in* tiket, dan meninjau *audit logs*.

### F-09: System Monitoring & Load Testing
- API, Worker, dan Scheduler mengekspor metrik Prometheus (`/metrics`).
- Grafana menyajikan dashboard terintegrasi: API latency/throughput/error rate, panjang antrean, laju admission, reservasi aktif, tingkat sukses checkout & pembayaran, kesehatan BullMQ, PostgreSQL, dan Redis.
- Tersedia skrip `k6` untuk skenario beban `100`, `1.000`, dan `10.000` VU.

---

## 5. User Stories & Acceptance Criteria

| Story ID | Persona | User Story | Acceptance Criteria (Ringkas) |
| :--- | :--- | :--- | :--- |
| **US-01** | Pembeli | Sebagai pengguna baru, saya ingin mendaftar dan login agar dapat mengikuti antrean tiket. | Registrasi dengan email unik berhasil (`201`), password di-hash `Argon2id`, login menyetel cookie `tr_session` `HttpOnly`. |
| **US-02** | Pembeli | Sebagai pembeli, saya ingin melihat daftar event dan sisa tiket agar bisa memilih acara yang diinginkan. | Katalog menampilkan event publik dengan harga dan sisa kuota akurat; filter dan pencarian bekerja dengan paginasi. |
| **US-03** | Pembeli | Sebagai pembeli, saya ingin bergabung ke Waiting Room dan bisa menutup browser tanpa kehilangan posisi. | Masuk antrean menghasilkan `queue_number` persisten; membuka ulang halaman mengembalikan posisi yang sama; tidak membuat entri ganda. |
| **US-04** | Pembeli | Sebagai pembeli di antrean, saya ingin mendapat notifikasi saat giliran masuk tiba agar tidak perlu memantau layar terus-menerus. | Saat dipromosikan ke `ADMITTED`, sistem mengirim notifikasi In-App + Socket.IO (jika online) + Web Push (jika diizinkan) + Email (jika diaktifkan). |
| **US-05** | Pembeli | Sebagai pembeli yang telah di-admit, saya ingin memilih kursi dan menguncinya sementara agar tidak diambil orang lain saat checkout. | Memilih kursi `AVAILABLE` mengubahnya menjadi `LOCKED` dalam satu transaksi DB; pengguna lain yang memilih kursi sama mendapat `409 Conflict`. |
| **US-06** | Pembeli | Sebagai pembeli, saya ingin menyelesaikan checkout dan simulasi pembayaran dengan aman walau saya tidak sengaja klik dua kali. | Permintaan duplikat dengan `Idempotency-Key` sama tidak membuat order atau tagihan ganda dan mengembalikan respons yang sama. |
| **US-07** | Pembeli | Sebagai pembeli, saya ingin menerima e-ticket dengan QR code setelah pembayaran berhasil. | Dalam `< 5 detik` (target) setelah `PAYMENT_SUCCEEDED`, worker menerbitkan e-ticket dengan `ticket_code` unik dan status order berubah menjadi `TICKETS_ISSUED`. |
| **US-08** | Sistem | Sebagai sistem, saya harus otomatis melepaskan kursi dari reservasi yang kedaluwarsa agar dapat dibeli pengguna lain. | Worker kedaluwarsa mengubah reservasi melewati `expires_at` menjadi `EXPIRED` dan mengembalikan kursi ke `AVAILABLE` secara atomik. |
| **US-09** | Admin | Sebagai admin, saya ingin membuat event beserta kategori dan kursi secara massal serta mengatur kecepatan antrean. | Admin dapat membuat event, menambahkan kategori, generate misal 500 kursi dalam satu aksi, dan mengubah `admission_rate_per_minute`. |
| **US-10** | Engineer | Sebagai engineer, saya ingin memantau metrik sistem real-time dan menjalankan uji beban `k6` untuk membuktikan ketahanan sistem. | Dashboard Grafana menampilkan seluruh metrik wajib dan skrip `k6` dapat dijalankan dengan laporan metrik dan threshold yang jelas. |

---

## 6. Core User Journeys

### Journey 1: Pembelian Tiket End-to-End (Happy Path)
1. Pembeli membuka halaman utama → memilih Event → klik **Join Waiting Room**.
2. Sistem memverifikasi login → mencatat `queue_entries` (`WAITING`) → menampilkan nomor antrean & estimasi tunggu.
3. Pembeli mengaktifkan notifikasi Web Push → menutup tab browser.
4. Scheduler mempromosikan pembeli (`ADMITTED`) → menerbitkan `queue_admissions` (`ACTIVE`, berlaku 15 menit) → mengirim Web Push & Email.
5. Pembeli membuka link dari notifikasi → masuk ke halaman pemilihan kursi/tiket → memilih 2 kursi → klik **Lock Seats & Continue**.
6. Sistem memvalidasi `Admission Token` → mengunci 2 kursi di PostgreSQL → membuat `Reservation` (`ACTIVE`, berlaku 10 menit).
7. Pembeli masuk ke halaman Checkout → klik **Proceed to Payment** → sistem membuat `Order` (`PENDING_PAYMENT`).
8. Pada halaman Payment Simulation, pembeli klik **Simulate Payment Success** → `Payment` menjadi `SUCCEEDED`, `Order` menjadi `PAID`, `Reservation` menjadi `CONFIRMED`, `Seat` menjadi `SOLD`.
9. Worker `ticket-issuance` menerbitkan 2 `tickets` (`ISSUED`), `Order` menjadi `TICKETS_ISSUED`, notifikasi terkirim.
10. Pembeli membuka halaman E-Ticket dan melihat 2 tiket beserta QR Code.

### Journey 2: Reservation Expiration & Recovery
1. Pembeli mengunci 2 kursi (`Reservation` berlaku 10 menit), namun menutup halaman sebelum membayar.
2. Setelah 10 menit berlalu, `reservation-lifecycle` worker menemukan reservasi melewati `expires_at`.
3. Worker menjalankan transaksi DB: mengubah `Reservation` menjadi `EXPIRED`, `Order` (jika ada dan masih `PENDING_PAYMENT`) menjadi `CANCELLED`, dan kursi kembali ke `AVAILABLE` (atau mengembalikan `available_quantity`).
4. Pembeli lain yang sedang berada di halaman pemilihan kursi langsung melihat kursi tersebut tersedia kembali.

---

## 7. MVP Scope vs Future Enhancements

### 7.1 MVP Scope (Wajib Dibangun pada Rilis 1.0)
Seluruh fitur **F-01 hingga F-09** pada Bagian 4, mencakup:
- Monorepo dengan 4 runtime terpisah (`web`, `api`, `worker`, `scheduler`).
- Virtual Waiting Room FIFO persisten + anti-bypass Admission Token.
- Seat Locking + General Admission Inventory Locking dengan PostgreSQL `FOR UPDATE`.
- Reservation Expiration otomatis.
- Checkout + Payment Simulation + Idempotency.
- Transactional Outbox + BullMQ Workers + E-Ticket Issuance.
- Notifikasi 4 kanal (In-App, Socket.IO, Web Push, Email).
- Admin Dashboard + Monitoring Prometheus/Grafana.
- Suite testing (Vitest, Playwright, Concurrency Test, k6).
- Deployment Docker Compose + Nginx + Cloudflare Tunnel.

### 7.2 Future Enhancements (Pasca-MVP / Out of Scope Rilis 1.0)
- Integrasi payment gateway sandbox eksternal (Midtrans/Stripe Test Mode).
- Peta kursi berbasis SVG/Canvas interaktif kustom per venue (MVP menggunakan grid terstruktur per *section* & *row*).
- Ekspor E-Ticket ke format Apple Wallet / Google Wallet & PDF bertanda tangan digital.
- Fitur *Waitlist* otomatis jika event sudah `SOLD_OUT` dan terjadi pembatalan/refund.
- Dukungan *multi-tenancy* untuk banyak Event Organizer terpisah.
