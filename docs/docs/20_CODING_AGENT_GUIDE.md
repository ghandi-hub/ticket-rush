# 20 — Coding Agent Guide: TicketRush

> **Document ID:** DOC-20  
> **Version:** 1.0.0  
> **Status:** MANDATORY OPERATING INSTRUCTIONS FOR AI CODING AGENT  
> **Authority:** Dokumen ini dan seluruh berkas di folder `docs/` adalah **sumber acuan implementasi yang mengikat (binding specification)**, bukan sekadar referensi opsional.  

---

## 1. Peran & Batasan AI Coding Agent

Anda bertindak sebagai **AI Coding Agent** yang mengimplementasikan aplikasi **TicketRush** secara ketat berdasarkan spesifikasi di folder `docs/`. Seluruh keputusan arsitektur, skema database, kontrak API, aturan bisnis, state machine, strategi konkurensi, dan infrastruktur **sudah diputuskan**.

### Aturan Wajib (NON-NEGOTIABLE)
1. **Baca Sebelum Menulis Kode:** Sebelum mengerjakan sebuah milestone/task di `19_IMPLEMENTATION_PLAN.md`, Anda **WAJIB** membaca seluruh dokumen yang dipetakan untuk milestone tersebut di `docs/README.md`.
2. **Dilarang Mengubah Arsitektur Sendiri:** Tetap gunakan Modular Monolith 4 proses (`web`, `api`, `worker`, `scheduler`) dan stack yang ditetapkan (`SvelteKit 2 + Svelte 5`, `Fastify 5`, `PostgreSQL 16 + Drizzle ORM`, `Redis 7 + BullMQ 5`).
3. **Dilarang Mengubah Database Schema di Luar `05_DATABASE.md`:** Nama tabel, nama kolom, tipe data, enum, constraint, dan urutan migrasi wajib persis sama dengan `05_DATABASE.md`.
4. **Dilarang Mengubah API Contract di Luar `06_API_SPEC.md`:** Method, path `/api/v1/*`, header (`Idempotency-Key`, `X-Admission-Token`, `X-Requested-With`), format response envelope, dan `error.code` wajib persis sama dengan `06_API_SPEC.md`.
5. **Dilarang Mengubah Business Rules & State Machines:** Seluruh `BR-001..BR-030` (`07_BUSINESS_RULES.md`) dan transisi status (`08_STATE_MACHINES.md`) wajib ditegakkan di backend.
6. **Dilarang Menambah Fitur di Luar Scope:** Jangan mengintegrasikan payment gateway nyata, OAuth pihak ketiga, atau fitur di bagian *Out of Scope* `00_PROJECT_OVERVIEW.md`.
7. **Dilarang Menghapus Fitur Existing:** Saat mengerjakan milestone baru, jangan menghapus atau merusak endpoint, tabel, atau test dari milestone sebelumnya.
8. **Wajib Menulis & Menjalankan Test:** Sebuah task **belum selesai** sebelum seluruh test yang disyaratkan pada `15_TEST_PLAN.md` dan `19_IMPLEMENTATION_PLAN.md` ditulis dan lulus (`exit code 0`).
9. **Wajib Memperbarui Progress:** Setelah menyelesaikan setiap task/milestone, perbarui status implementasi di `docs/PROJECT_STATUS.md` (atau log progress implementasi) dan catat setiap penyimpangan teknis jika terpaksa terjadi.

---

## 2. Protokol Eksekusi Per Task

Ikuti urutan langkah ini untuk setiap Task (`M1-T1` s/d `M16-T1`):

1. **Verifikasi Dependency:** Pastikan seluruh milestone/task dependensi pada `19_IMPLEMENTATION_PLAN.md` telah selesai dan test-nya hijau.
2. **Muat Konteks Dokumen:** Baca dokumen acuan milestone terkait (daftar lengkap di `docs/README.md`).
3. **Implementasi Kode:** Buat/modifikasi file sesuai daftar `Files to Create` / `Files to Modify` dengan mematuhi:
   - TypeScript `strict: true` (dilarang menggunakan `any` tanpa alasan eksplisit).
   - Validasi Zod untuk seluruh input HTTP dan payload job BullMQ.
   - Transaksi PostgreSQL + `FOR UPDATE` + Canonical Lock Order (`10_CONCURRENCY.md`) untuk seluruh mutasi inventori/reservasi/order/pembayaran.
   - Transactional Outbox (`ADR-006`) — dilarang memanggil `queue.add()` langsung dari transaksi bisnis kritis.
   - Tidak ada I/O jaringan eksternal atau `sleep()` di dalam `db.transaction()`.
4. **Tulis & Jalankan Pengujian:** Jalankan `pnpm typecheck`, `pnpm lint`, dan suite test milestone terkait (`pnpm test:unit`, `pnpm test:integration`, `pnpm test:worker`, `pnpm test:concurrency`, atau `pnpm test:e2e`).
5. **Verifikasi Acceptance Criteria:** Periksa satu per satu acceptance criteria task di `19_IMPLEMENTATION_PLAN.md`.
6. **Commit & Update Status:** Buat commit bersih per task dan perbarui catatan progress.

---

## 3. Aturan Berhenti & Eskalasi (Stop-and-Ask Policy)

Coding Agent **WAJIB BERHENTI** dan meminta keputusan manusia (Architect/Owner) apabila menemukan salah satu kondisi berikut:
1. Terdapat konflik nyata antar dokumen di `docs/` yang berdampak pada **integritas transaksi**, **keamanan (auth/CSRF/admission)**, atau **skema data**.
2. Suatu library pada stack yang ditentukan mengalami *breaking change* fatal yang memaksa perubahan arsitektur atau penggantian dependency utama.
3. Terdapat *security vulnerability* yang mengharuskan perubahan kontrak API atau skema database.

Apabila masalah hanyalah detail kecil non-arsitektural (mis. nama helper internal atau kelas utility Tailwind), selesaikan secara mandiri tanpa menyimpang dari spesifikasi, dan catat bila relevan.

---

## 4. Checklist Larangan Kritis (Anti-Regression Guardrails)

Sebelum menyelesaikan setiap milestone, pastikan **TIDAK ADA** pelanggaran berikut di kode Anda:
- [ ] Menyimpan stok tiket hanya di Redis tanpa transaksi PostgreSQL.
- [ ] Mengunci kursi tanpa `ORDER BY id ASC FOR UPDATE` (risiko deadlock).
- [ ] Menjalankan `sleep(3000)` pada `DELAYED_SUCCESS` di dalam `db.transaction()`.
- [ ] Mengabaikan header `Idempotency-Key` atau tidak memeriksa `request_hash`.
- [ ] Percaya pada `price` / `totalAmount` yang dikirim dari body frontend.
- [ ] Membolehkan `POST /reservations` tanpa verifikasi `X-Admission-Token` ketika `event.waiting_room_enabled = true`.
- [ ] Menggunakan `sql.raw()` dengan input user atau `{@html}` Svelte dengan input user.
- [ ] Mencatat `tr_session`, `password`, atau `X-Admission-Token` mentah ke log Pino.
- [ ] Mengekspos `/metrics` ke publik melalui Nginx.
- [ ] Mengklaim sistem lolos `10.000 VU` tanpa menjalankan `k6` dan menyertakan bukti laporan aktual.
