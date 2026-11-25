# 12 — Notification System Specification: TicketRush

> **Document ID:** DOC-12  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `ADR-008`, `05_DATABASE.md`, `06_API_SPEC.md`, `11_ASYNC_JOBS.md`  

---

## 1. Notification Architecture & Delivery Guarantees

TicketRush menerapkan arsitektur **Multi-Channel Fan-Out** dengan 4 kanal pengiriman:
1. **In-App Notification (`notifications` table):** Selalu ditulis secara sinkron di dalam `dispatch-notification` worker menggunakan `INSERT ... ON CONFLICT (dedupe_key) DO NOTHING`. Menjadi catatan permanen di Notification Center.
2. **Socket.IO Real-Time (`@socket.io/redis-emitter`):** Dipancarkan ke room `user:<userId>` segera setelah notifikasi in-app tersimpan. Hanya diterima jika pengguna sedang memiliki tab aktif.
3. **Web Push API (`web-push` + VAPID + Service Worker):** Dikirim melalui job `send-web-push` terpisah untuk setiap `push_subscriptions` aktif milik user apabila `notification_preferences.web_push_enabled = true`.
4. **Email (`Nodemailer`):** Dikirim melalui job `send-email` terpisah apabila `notification_preferences.email_enabled = true` (atau sebagai *fallback* untuk event kritis saat user tidak punya push subscription aktif).

### Batasan Nyata (Tidak Menjanjikan 100% Real-Time Delivery)
Dokumentasi dan antarmuka UI **wajib** mengomunikasikan secara jujur bahwa pengiriman Web Push dan Email tidak dapat dijamin 100% instan karena faktor di luar kendali server:
- **Browser & OS:** Safari iOS hanya mendukung Web Push jika situs ditambahkan ke *Home Screen* (PWA, iOS 16.4+); mode *Battery Saver* / *Do Not Disturb* OS dapat menunda push.
- **Permission:** Pengguna dapat menolak (*denied*) atau mencabut izin notifikasi browser kapan saja.
- **Konektivitas:** Perangkat yang sepenuhnya offline baru menerima push saat kembali online (selama TTL push belum habis; TTL diset sesuai sisa jendela admission).
- **Email Deliverability:** Pengiriman email bergantung pada server SMTP (pada mode simulasi lokal menggunakan **Mailpit** di port web `8025`).

---

## 2. Notification Events, Triggers & Channel Matrix

| Event Type | Trigger | In-App | Socket.IO | Web Push | Email | Push TTL |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `QUEUE_ADMITTED` | Worker `admit-batch` mempromosikan user | Ya | Ya (`queue:admitted` + `notification:new`) | Ya (High Urgency) | Ya (dan Fallback) | `admission_window_seconds` (900s) |
| `RESERVATION_EXPIRING` | Scheduler menemukan reservasi sisa `<= 2 menit` | Ya | Ya (`notification:new`) | Ya (High Urgency) | Tidak | `120s` |
| `RESERVATION_EXPIRED` | Worker melepaskan reservasi kedaluwarsa | Ya | Ya (`notification:new`) | Ya (Normal) | Tidak | `300s` |
| `PAYMENT_SUCCEEDED` | `POST /payments/simulate` sukses (`order.paid`) | Ya | Ya (`notification:new`) | Ya (Normal) | Ya | `3600s` |
| `PAYMENT_FAILED` | `POST /payments/simulate` gagal (`payment.failed`) | Ya | Ya (`notification:new`) | Ya (Normal) | Tidak | `600s` |
| `TICKET_ISSUED` | Worker `issue-tickets` selesai (`ticket.issued`) | Ya | Ya (`order:tickets_issued` + `notification:new`) | Ya (Normal) | Ya (dan Fallback) | `86400s` |

---

## 3. Notification Templates & Example Payloads

### 3.1 `QUEUE_ADMITTED`
- **Title:** `Giliran Anda Tiba! Masuk ke {{eventTitle}}`
- **Body:** `Anda telah diterima dari ruang tunggu. Selesaikan pemilihan kursi sebelum {{expiresAtFormatted}}.`
- **Action URL:** `/events/{{eventId}}/select`

**Contoh Web Push Payload (JSON dikirim ke Service Worker):**
```json
{
  "notificationId": "9f1c2e34-...",
  "eventType": "QUEUE_ADMITTED",
  "title": "Giliran Anda Tiba! Masuk ke Neon Pulse World Tour",
  "body": "Anda telah diterima dari ruang tunggu. Jendela masuk berlaku 15 menit.",
  "actionUrl": "/events/3a8b.../select",
  "tag": "queue-admitted-3a8b",
  "requireInteraction": true
}
```

### 3.2 `RESERVATION_EXPIRING`
- **Title:** `Reservasi Hampir Habis ({{remainingMinutes}} menit tersisa)`
- **Body:** `Segera selesaikan pembayaran untuk {{eventTitle}} sebelum kursi dilepaskan otomatis.`
- **Action URL:** `/checkout/{{reservationId}}`

### 3.3 `PAYMENT_SUCCEEDED`
- **Title:** `Pembayaran Berhasil — Order {{orderNumber}}`
- **Body:** `Pembayaran sebesar Rp {{totalAmountFormatted}} telah dikonfirmasi. E-ticket Anda sedang diterbitkan.`
- **Action URL:** `/dashboard/orders/{{orderId}}`

### 3.4 `PAYMENT_FAILED`
- **Title:** `Simulasi Pembayaran Gagal — Order {{orderNumber}}`
- **Body:** `Pembayaran gagal diproses. Anda dapat mencoba lagi sebelum waktu reservasi berakhir.`
- **Action URL:** `/payment/{{orderId}}`

### 3.5 `TICKET_ISSUED`
- **Title:** `E-Ticket Anda Siap! ({{ticketCount}} Tiket)`
- **Body:** `{{ticketCount}} e-ticket untuk {{eventTitle}} telah diterbitkan dan siap digunakan.`
- **Action URL:** `/tickets?orderId={{orderId}}`

---

## 4. Web Push & Service Worker Lifecycle

1. **VAPID Keys:** Dihasilkan satu kali via `npx web-push generate-vapid-keys` dan disimpan di env `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:admin@ticketrush.local`.
2. **Browser Permission Flow (Frontend):**
   - Jangan meminta izin push saat halaman pertama kali dibuka (*auto-prompt* diblokir browser).
   - Tampilkan tombol eksplisit **"Aktifkan Notifikasi Giliran"** pada halaman Waiting Room dan Notification Preferences.
   - Saat diklik: panggil `Notification.requestPermission()` → jika `'granted'`, daftarkan `/sw.js`, panggil `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, lalu kirim hasil ke `POST /api/v1/notifications/push/subscribe`.
3. **Service Worker (`apps/web/static/sw.js`):**
   - Handler `self.addEventListener('push', ...)`: parse JSON, tampilkan `self.registration.showNotification(data.title, { body, icon, badge, tag, requireInteraction, data: { actionUrl } })`.
   - Handler `self.addEventListener('notificationclick', ...)`: tutup notifikasi, fokuskan tab TicketRush yang sudah terbuka atau buka `clients.openWindow(actionUrl)`.
4. **Subscription Expiry & Cleanup:**
   - Jika `web-push` melempar error dengan `statusCode === 404` atau `statusCode === 410`: tandai `push_subscriptions.is_active = false`, jangan retry job.
   - Jika `statusCode === 429` atau `5xx`: lempar error agar BullMQ melakukan retry dengan exponential backoff (maks 5x).

---

## 5. Email Delivery (`Nodemailer`) & Fallback Mechanism

- **Konfigurasi SMTP:** Menggunakan env `SMTP_HOST` (default `mailpit`), `SMTP_PORT` (`1025`), `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `EMAIL_FROM="TicketRush <no-reply@ticketrush.local>"`.
- **Format Email:** HTML responsif sederhana + versi `text/plain` wajib disertakan pada setiap email.
- **Fallback Logic di `dispatch-notification`:**
  1. Selalu simpan ke `notifications` (In-App) dan emit ke Socket.IO.
  2. Cek `notification_preferences` user:
     - Jika `web_push_enabled = true`, ambil semua `push_subscriptions` dengan `is_active = true`. Jika ada, enqueue `send-web-push` per subscription.
     - Jika `email_enabled = true` **DAN** event termasuk kategori email (`QUEUE_ADMITTED`, `PAYMENT_SUCCEEDED`, `TICKET_ISSUED`), enqueue `send-email`.
     - Jika `eventType` adalah `QUEUE_ADMITTED` atau `TICKET_ISSUED`, user tidak memiliki push subscription aktif, dan `email_enabled = true`, tandai header log `fallbackReason: "NO_ACTIVE_PUSH_SUBSCRIPTION"` untuk observabilitas.
- **Offline Behavior:** Saat pengguna kembali membuka aplikasi setelah offline, SvelteKit memuat ulang `GET /api/v1/notifications?unreadOnly=true` dan `GET /api/v1/events/:eventId/queue/status` untuk sinkronisasi penuh.
