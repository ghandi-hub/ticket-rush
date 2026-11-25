# Hasil Load Test TicketRush (docs/16)

Eksekusi: 2026-11-25, host yang sama dengan stack (AMD Ryzen 5 3500U, 4C/8T, 9,3 GB RAM).
k6 v0.54.0 dijalankan lokal terhadap API `http://localhost:4000` dengan `LOAD_TEST_MODE=true`.

> Sesuai docs/16 §1: angka di bawah adalah hasil pengukuran aktual, bukan klaim kapasitas.
> Beban generator berada di mesin yang sama dengan aplikasi, sehingga latensi mencakup
> perebutan CPU antara k6, API, PostgreSQL, Redis, worker, dan scheduler (load average
> host 2,6–3,6 selama uji).

## Ringkasan

- **100 VUs — LULUS seluruh threshold.**
  - `http_req_failed` 0,04% (target < 1%)
  - `http_req_duration{events}` p95 **148,69 ms** (target < 150 ms)
  - `http_req_duration{reservations}` p95 **211,16 ms** (target < 400 ms)
  - 201.644 request, 100 reservasi terkonfirmasi, 1 konflik 409 (rebutan kursi)
  - Invarian integritas: **semua PASS** (0 oversold, 0 double booking, 0 order stuck)
- **1.000 VUs — melewati threshold latensi, integritas tetap utuh.**
  - `http_req_failed` **0,15%** (masih < 1%)
  - `http_req_duration{events}` p95 1,53 s (target < 150 ms) : GAGAL
  - `http_req_duration{queue_status}` p95 2,49 s (target < 250 ms) : GAGAL
  - `http_req_duration{reservations}` p95 2,59 s (target < 800 ms) : GAGAL
  - 284.714 request, 515 reservasi + 515 pembayaran sukses, 943 admission
  - Invarian integritas: **semua PASS** (0 oversold, 0 double booking, 0 order stuck)
- **10.000 VUs — tidak selesai.** k6 berhenti saat fase init pada 8.657/10.000 VU:
  proses generator kehabisan memori di host 9,3 GB yang juga menjalankan seluruh stack.
  Tidak ada angka latensi/RPS 10.000 VU yang bisa dilaporkan. Untuk uji ini perlu mesin
  load generator terpisah (rekomendasi docs/16 §2).

## Detail per skenario

| Skenario | VUs | Request | Gagal | p95 events | p95 queue_status | p95 reservations | 5xx |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A (baseline) | 100 | 201.644 | 0,04% | 148,69 ms | n/a | 211,16 ms | 0 |
| B (flash crowd) | 1.000 | 284.714 | 0,15% | 1,53 s | 2,49 s | 2,59 s | 0,15% |
| C (stress) | 10.000 | — | — | — | — | — | tidak selesai |

## Invarian pasca-uji (docs/16 §4)

Semua dijalankan via `tests/load/verify-integrity.ts`:

- `ticket_categories.available_quantity < 0` → **0**
- Seat dengan >1 tiket aktif (`ISSUED`/`CHECKED_IN`) → **0**
- Order masih `PAID` setelah worker selesai → **0** (semua berlanjut ke `TICKETS_ISSUED`)
- Duplikat tiket per `(order_id, item_sequence)` → **0**

## Kesimpulan

- Integritas transaksi (anti-overselling, anti-double-booking, tidak ada tiket ganda)
  bertahan **pada semua beban yang berhasil dijalankan**, termasuk 1.000 VU.
- Kapasitas *home server* tunggal (4 vCPU/8 GB, generator di mesin yang sama) berada
  di antara 100 dan 1.000 VUs untuk target latensi docs/16. Titik penurunan tajam
  terlihat pada 1.000 VU: p95 naik ~10x sementara error rate tetap di bawah 1%.
- Uji 10.000 VU memerlukan mesin load generator terpisah dan belum terbukti.
