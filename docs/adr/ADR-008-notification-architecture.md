# ADR-008: Arsitektur Notifikasi Multi-Kanal dengan Independent Fan-Out

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Senior Backend Engineer, Senior Frontend Engineer
- **Related Docs:** `11_ASYNC_JOBS.md`, `12_NOTIFICATIONS.md`

## Context
Pengguna yang mengantre di Virtual Waiting Room harus dapat menutup tab browser tanpa kehilangan giliran masuk, serta menerima pemberitahuan saat status pembayaran dan e-ticket berubah. Namun, Web Push memiliki keterbatasan browser/perangkat (izin ditolak, Safari iOS perlu PWA, perangkat offline) dan koneksi WebSocket hanya aktif saat tab terbuka.

## Decision
Menggunakan arsitektur **Multi-Channel Fan-Out** asinkron dengan **In-App Notification (PostgreSQL)** sebagai basis yang selalu tersimpan, ditambah tiga kanal pengiriman independen:
1. **In-App (`notifications` table):** Selalu ditulis pertama kali oleh `dispatch-notification` worker.
2. **Socket.IO (`@socket.io/redis-emitter`):** Dikirim segera jika pengguna sedang online di room `user:<userId>`.
3. **Web Push (`web-push` + Service Worker + VAPID):** Dieksekusi melalui sub-job `send-web-push` untuk setiap `push_subscriptions` aktif milik user jika preferensi `web_push_enabled = true`.
4. **Email (`Nodemailer`):** Dieksekusi melalui sub-job `send-email` jika preferensi `email_enabled = true` (atau sebagai *fallback* otomatis untuk event kritis `QUEUE_ADMITTED` & `TICKET_ISSUED` bila user tidak memiliki push subscription aktif).

## Alternatives Considered
1. **Pengiriman sinkron di dalam API handler:**
   - *Ditolak:* Latensi SMTP/Push Service (200 ms – 5 detik) akan melumpuhkan API saat trafik tinggi.
2. **Satu job menangani semua kanal sekaligus:**
   - *Ditolak:* Kegagalan SMTP akan memicu retry ulang Web Push sehingga user menerima notifikasi push ganda.

## Consequences
- **Positif:** Kegagalan satu kanal tidak memengaruhi kanal lainnya; tidak ada pengiriman ganda saat retry; pengguna tetap dapat melihat riwayat notifikasi di Notification Center kapan saja.
- **Negatif:** Tidak ada jaminan 100% pengiriman *real-time* ke perangkat offline (keterbatasan inheren browser/OS/jaringan yang harus dikomunikasikan jelas di UI).

## Implementation Requirements
1. Setiap event notifikasi memiliki `dedupe_key` unik di tabel `notifications` agar tidak membuat notifikasi in-app ganda.
2. Error HTTP `404` atau `410` dari Push Endpoint wajib menonaktifkan baris `push_subscriptions` terkait (`is_active = false`) tanpa retry.
3. `apps/web/static/sw.js` wajib menangani event `push` dan `notificationclick` untuk membuka URL target.
