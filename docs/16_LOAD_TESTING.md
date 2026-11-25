# 16 — Load Testing Specification (k6): TicketRush

> **Document ID:** DOC-16  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Tool:** Grafana k6 (`tests/load/`)  
> **Related Docs:** `02_SRS.md`, `15_TEST_PLAN.md`, `17_OBSERVABILITY.md`, `18_DEPLOYMENT.md`  

---

## 1. Penting: Perbedaan Metrik & Kebijakan Klaim Performa

> **PERINGATAN WAJIB:** Dokumen ini mendefinisikan **rencana pengujian dan threshold target**. Tidak ada klaim bahwa sistem pada *home server* Ubuntu mampu menangani `10.000` pengguna simultan sebelum pengujian `k6` benar-benar dijalankan dan laporan aktualnya terdokumentasi.

Coding Agent dan evaluator wajib membedakan secara tegas 4 metrik berikut:
1. **Virtual Users (VUs):** Jumlah pengguna simulasi aktif di k6 yang menjalankan loop skrip (termasuk waktu jeda *think time* / polling 5 detik). `10.000 VU` dengan *polling* tiap `10 detik` berarti ~`1.000 req/detik`, bukan `10.000 transaksi DB/detik`.
2. **Concurrent Connections:** Jumlah koneksi TCP/HTTP/WebSocket terbuka secara simultan ke Nginx dan API.
3. **Throughput (RPS):** Jumlah permintaan HTTP yang diselesaikan per detik (`http_reqs`).
4. **Actual Completed Transactions (TPS):** Jumlah reservasi/order/pembayaran aktual yang berhasil di-commit di PostgreSQL per detik (dibatasi secara sadar oleh `max_active_admissions` dan `admission_rate_per_minute` pada Waiting Room).

---

## 2. Test Environment & Pre-Test Setup

- **Target:** Instance TicketRush di Docker Compose (`http://localhost:80` via Nginx lokal agar tidak terkena rate limit jaringan eksternal Cloudflare saat uji beban).
- **Load Generator Machine:** Disarankan dijalankan dari mesin terpisah di LAN lokal agar `k6` tidak memperebutkan CPU/RAM dengan container TicketRush di *home server* (`4 vCPU`, `8 GB RAM`). Jika dijalankan di mesin yang sama, catat hal tersebut di laporan hasil.
- **Seed Khusus Load Test (`tests/load/seed-loadtest.ts`):**
  - Membuat akun uji (`loaduser_00001@test.local` s/d `loaduser_10000@test.local`) + token sesi pre-seeded (atau login batch awal) agar skenario tidak terhambat rate limit `POST /auth/login`.
  - Membuat Event uji khusus: `1.000` kursi `SEATED` + `2.000` tiket `GENERAL_ADMISSION`, `max_active_admissions = 150`, `admission_rate_per_minute = 300`.
- **Rate Limit Override untuk Load Test:** Atur `LOAD_TEST_MODE=true` hanya pada lingkungan staging/uji agar IP tunggal mesin `k6` tidak terblokir oleh rule IP Nginx, sambil tetap mempertahankan proteksi konkurensi PostgreSQL dan Waiting Room.

---

## 3. k6 Test Scenarios

### Skenario A: Baseline Functional Load — `100 VUs` (`tests/load/scenario-100vu.js`)
- **Tujuan:** Memvalidasi alur end-to-end penuh (buka event → join waiting room → poll hingga admitted → reserve → checkout → simulate payment → cek e-ticket) pada skala kecil.
- **Stages (Ramp-up / Hold / Ramp-down):**
  - `0s → 30s`: Ramp-up `0 → 100 VUs`
  - `30s → 3m30s`: Steady `100 VUs` (3 menit)
  - `3m30s → 4m00s`: Ramp-down `100 → 0 VUs`
- **Target Thresholds `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]`:**
  - `http_req_failed` (5xx / network error): `< 1%` (catatan: `409 Conflict` saat rebutan kursi adalah respons bisnis valid dan tidak dihitung sebagai kegagalan sistem — gunakan `http.setResponseCallback(http.expectedStatuses(200, 201, 409))`).
  - `http_req_duration{endpoint:events}`: `p(95) < 150ms`
  - `http_req_duration{endpoint:reservations}`: `p(95) < 400ms`
  - **Invarian Pasca-Uji (Wajib 100%):** `oversold_count === 0`, `double_booked_seats === 0`, `duplicate_tickets === 0`.

### Skenario B: Flash-Crowd Ticket War — `1.000 VUs` (`tests/load/scenario-1000vu.js`)
- **Tujuan:** Mensimulasikan pembukaan penjualan tiket mendadak dengan `1.000` pengguna bergabung ke Waiting Room dalam 1 menit, lalu sebagian yang ter-admit bersaing membeli tiket terbatas (`200` tiket).
- **Stages:**
  - `0s → 60s`: Ramp-up `0 → 1.000 VUs` (lonjakan masuk Waiting Room)
  - `60s → 6m00s`: Steady `1.000 VUs` (waiting room polling setiap `5–7 detik` + pembeli ter-admit melakukan reservasi & bayar)
  - `6m00s → 7m00s`: Ramp-down `1.000 → 0 VUs`
- **Request Rate Perkiraan:** ~`150–250 RPS` gabungan (mayoritas read status antrean dari cache Redis).
- **Target Thresholds `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]`:**
  - `http_req_duration{endpoint:queue_status}`: `p(95) < 250ms`
  - `http_req_duration{endpoint:reservations}`: `p(95) < 800ms`
  - System 5xx error rate: `< 1%`
  - **Invarian Pasca-Uji (Wajib 100%):** Total tiket terjual `<= 200`, `available_quantity >= 0`, `0` double booking, `0` kehilangan data antrean.

### Skenario C: Extreme Stress / Breaking-Point Test — `10.000 VUs` (`tests/load/scenario-10000vu.js`)
- **Tujuan:** Menemukan batas kapasitas aktual (*breaking point*) *home server* Ubuntu saat `10.000 VUs` mengakses Waiting Room secara simultan, serta membuktikan bahwa sistem melakukan *graceful degradation* (tetap bebas *overselling* dan tidak merusak integritas PostgreSQL meskipun latensi naik atau rate limiter mulai menolak sebagian request dengan `429`/`503`).
- **Stages:**
  - `0s → 2m`: Ramp-up `0 → 2.500 VUs`
  - `2m → 4m`: Ramp-up `2.500 → 5.000 VUs`
  - `4m → 7m`: Ramp-up `5.000 → 10.000 VUs` (polling interval `10–15 detik` dengan jitter)
  - `7m → 10m`: Hold `10.000 VUs` (3 menit)
  - `10m → 11m`: Ramp-down `10.000 → 0 VUs`
- **Kriteria Evaluasi (Bukan Klaim Pra-Uji):**
  - **Hard Pass Criteria (Integritas Data — Wajib Lulus di Semua Beban):** `0` overselling, `0` double booking, `0` korupsi data PostgreSQL, PostgreSQL & Redis tidak crash OOM.
  - **Observable Metrics (Dicatat Apa Adanya):** Titik VU/RPS saat `p95 > 1000ms`, titik awal munculnya `429`/`503`, puncak penggunaan CPU/RAM per container (`docker stats` / Prometheus).

---

## 4. Custom k6 Metrics & Post-Test Verification Script

Setiap skrip `k6` wajib mencatat custom metrics:
- `ticketrush_queue_joins_total` (Counter)
- `ticketrush_admissions_received_total` (Counter)
- `ticketrush_reservations_created_total` (Counter)
- `ticketrush_reservations_conflict_total` (Counter — `409`)
- `ticketrush_payments_succeeded_total` (Counter)
- `ticketrush_system_5xx_total` (Counter)

Setelah setiap eksekusi `k6`, jalankan skrip verifikasi SQL (`tests/load/verify-integrity.ts`) yang memeriksa:
1. `SELECT COUNT(*) FROM ticket_categories WHERE available_quantity < 0` → wajib `0`.
2. `SELECT seat_id, COUNT(*) FROM tickets WHERE seat_id IS NOT NULL AND status IN ('ISSUED','CHECKED_IN') GROUP BY seat_id HAVING COUNT(*) > 1` → wajib `0` baris.
3. `SELECT COUNT(*) FROM orders WHERE status = 'PAID'` (setelah tunggu 30 detik worker selesai) → wajib `0` (semua sudah `TICKETS_ISSUED`).
4. Simpan laporan JSON + ringkasan Markdown ke `tests/load/reports/YYYYMMDD-scenario-<N>vu.md`.
