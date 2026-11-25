# 00 — Project Overview: TicketRush

> **Document ID:** DOC-00  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Target Audience:** AI Coding Agent, Software Architects, Engineers, QA  

---

## 1. Project Vision

**TicketRush** adalah platform simulasi pembelian tiket berbasis web yang dirancang khusus untuk mendemonstrasikan arsitektur backend *high-concurrency* yang tangguh, konsisten secara transaksional, dan dapat diuji secara terukur. Aplikasi ini mensimulasikan skenario *ticket war* (lonjakan trafik simultan saat penjualan tiket konser atau acara populer dibuka) dengan memastikan keadilan antrean (*FIFO Virtual Waiting Room*), integritas inventori (*zero overselling* dan *zero double booking*), pemrosesan asinkron yang andal, serta observabilitas sistem secara menyeluruh.

TicketRush bukan platform komersial dan tidak memproses uang sungguhan. Seluruh proses pembayaran dilakukan melalui mesin simulasi pembayaran internal yang deterministik dan dapat dikendalikan untuk keperluan pengujian serta demonstrasi portofolio.

---

## 2. Problem Statement

Pada sistem pembelian tiket konvensional, lonjakan permintaan mendadak (*flash crowd*) menimbulkan lima masalah rekayasa kritis:

1. **Database Contention & Cascading Failure:** Ribuan pengguna mengakses halaman pemilihan kursi dan checkout secara bersamaan sehingga menghabiskan koneksi database dan menjatuhkan API server.
2. **Overselling & Double Booking:** Tanpa strategi *locking* dan *transaction isolation* yang tepat, dua transaksi bersamaan dapat membaca stok tersisa `1` atau kursi `AVAILABLE`, lalu keduanya berhasil melakukan pembelian.
3. **Duplicate Transactions:** Pengguna yang menekan tombol checkout/bayar berulang kali atau jaringan yang melakukan *retry* dapat menciptakan pesanan atau tiket ganda jika tidak ada mekanisme *idempotency*.
4. **Abandonment & Locked Inventory:** Pengguna yang memilih kursi namun meninggalkan halaman tanpa membayar menyebabkan kursi terkunci selamanya jika tidak ada mekanisme *reservation expiration* yang otomatis melepaskan inventori.
5. **Poor Queue Experience:** Pengguna terpaksa terus membuka tab browser selama mengantre karena tidak ada persistensi posisi antrean maupun sistem notifikasi saat giliran masuk (*admission*) tiba.

TicketRush memecahkan seluruh masalah di atas menggunakan pendekatan arsitektur **Modular Monolith** dengan **PostgreSQL** sebagai *single source of truth*, **Redis + BullMQ** untuk antrean dan koordinasi asinkron, **Transactional Outbox Pattern**, serta pemantauan metrik melalui **Prometheus + Grafana**.

---

## 3. Project Objectives

| Objective ID | Tujuan | Indikator Keberhasilan |
| :--- | :--- | :--- |
| **OBJ-01** | Mendemonstrasikan arsitektur backend *high-concurrency* sebagai proyek portofolio | Seluruh proses (Web, API, Worker, Scheduler) berjalan stabil di Docker Compose dan lolos uji beban `k6`. |
| **OBJ-02** | Mengimplementasikan Virtual Waiting Room berbasis FIFO yang persisten | Posisi antrean tetap terjaga saat pengguna *refresh*, menutup tab, atau *reconnect*; tidak ada *queue bypass*. |
| **OBJ-03** | Menjamin *zero overselling* dan *zero double booking* | Pada uji konkurensi (`100` request paralel memperebutkan `1` tiket/kursi), tepat `1` transaksi berhasil dan `99` ditolak bersih (`409 Conflict`). |
| **OBJ-04** | Mengimplementasikan *seat locking* dan *reservation expiration* otomatis | Kursi terkunci selama `10 menit` (konfigurabel per event) dan otomatis dilepaskan ke `AVAILABLE` dalam `<= 30 detik` setelah kedaluwarsa. |
| **OBJ-05** | Memisahkan pemrosesan asinkron via Redis + BullMQ + Transactional Outbox | Penerbitan e-ticket, pengiriman notifikasi, dan *cleanup* berjalan di proses `worker` terpisah dengan *retry* dan *dead-letter handling*. |
| **OBJ-06** | Menjamin *idempotency* pada seluruh operasi mutasi kritis | Request duplikat dengan `Idempotency-Key` yang sama mengembalikan respons identik tanpa efek samping ganda. |
| **OBJ-07** | Menyediakan notifikasi multi-kanal (*In-App*, *Socket.IO*, *Web Push*, *Email*) | Pengguna mendapat pemberitahuan giliran masuk, konfirmasi pembayaran, dan penerbitan e-ticket dengan mekanisme *fallback*. |
| **OBJ-08** | Menyediakan simulasi pembayaran dan penerbitan e-ticket | Pembayaran dapat disimulasikan (`SUCCEEDED`, `FAILED`, `TIMEOUT`) tanpa payment gateway pihak ketiga; e-ticket memiliki kode unik dan QR code. |
| **OBJ-09** | Menyediakan Admin Dashboard & System Monitoring Dashboard | Admin dapat mengelola event, kategori, kursi, laju *admission*, serta memantau metrik API, queue, worker, DB, dan Redis di Grafana. |
| **OBJ-10** | Menyediakan fasilitas *load testing* dan bukti performa terukur | Skrip `k6` untuk skenario `100`, `1.000`, dan `10.000` Virtual Users tersedia bersama laporan metrik aktual. |

---

## 4. Scope

### 4.1 In Scope (MVP & Core System)
- Autentikasi dan otorisasi berbasis sesi (*session cookie* `HttpOnly` + `Argon2id`) dengan dua peran: `USER` dan `ADMIN`.
- Manajemen Event, Kategori Tiket (*General Admission* / kuota jumlah dan *Assigned Seating* / peta kursi bernomor), serta kontrol status event.
- Virtual Waiting Room berbasis FIFO dengan nomor antrean, estimasi waktu tunggu, persistensi posisi, *heartbeat*, dan penerbitan *Admission Token* berjangka waktu.
- Penguncian kursi/inventori (*seat locking*) dan pembuatan reservasi berbatas waktu (*TTL* default `10 menit`) menggunakan PostgreSQL *row-level locking*.
- Proses Checkout, pembuatan Order, dan halaman Simulasi Pembayaran (pilihan hasil: Sukses, Gagal, atau Simulasi Delay/Timeout).
- Penerbitan E-Ticket asinkron dengan kode unik (`TKT-...`), payload QR Code, tampilan halaman e-ticket, dan unduhan JSON/HTML cetak.
- Mekanisme *Idempotency* pada level HTTP API dan *Background Job*.
- Sistem Notifikasi multi-kanal: In-App Notification Center, real-time Socket.IO, Web Push API (Service Worker + VAPID), dan Email via Nodemailer (SMTP / Mailpit).
- Admin Dashboard (CRUD Event, Kategori, Kursi, Konfigurasi Waiting Room, Monitoring Order, Check-in Tiket, Audit Log) dan integrasi Grafana/Prometheus.
- Rangkaian pengujian otomatis: Unit & Integration (Vitest), E2E (Playwright), Concurrency Test, dan Load Testing (k6).
- Deployment menggunakan Docker Compose, Nginx reverse proxy, dan Cloudflare Tunnel pada *home server* Ubuntu.

### 4.2 Out of Scope (Explicitly Excluded)
- Integrasi payment gateway sungguhan (Stripe, Midtrans, Xendit, dsb.) atau pemrosesan uang/kartu kredit nyata.
- Fitur *ticket resale*, transfer kepemilikan tiket antar pengguna, atau *secondary marketplace*.
- Pembuatan PDF e-ticket kompleks dengan tanda tangan digital kriptografis X.509 (e-ticket cukup berformat tampilan web *print-ready* + QR Code terverifikasi HMAC).
- Arsitektur Microservices, Kubernetes, atau *multi-region active-active replication* (tahap awal wajib **Modular Monolith**).
- Aplikasi mobile native (iOS/Android); antarmuka hanya berbasis web responsif (*Progressive Web App* dasar untuk Web Push).
- Login pihak ketiga (OAuth2 Google/GitHub) atau *Multi-Factor Authentication (MFA)* pada fase MVP.
- Promo code, voucher diskon dinamis, atau perhitungan pajak multi-negara.

---

## 5. User Personas

| Persona | Profil | Tujuan Utama | Tantangan |
| :--- | :--- | :--- | :--- |
| **Raka (Pembeli Tiket / Fan)** | Pengguna akhir berusia 22 tahun yang menggunakan ponsel dan laptop untuk membeli tiket konser favoritnya. | Masuk antrean secepat mungkin, bisa menutup tab sambil menunggu notifikasi giliran masuk, memilih kursi yang tersedia, dan langsung mendapatkan e-ticket. | Koneksi internet tidak selalu stabil, sering menekan tombol berulang kali saat panik, dan khawatir kehilangan posisi antrean jika tab tertutup. |
| **Dina (Event Organizer / Admin)** | Operator acara yang mengatur pembukaan penjualan tiket. | Membuat event, menentukan kategori & kapasitas kursi, membuka ruang tunggu (*waiting room*), mengatur kecepatan *admission rate*, dan memantau penjualan. | Harus memastikan tidak ada tiket terjual melebihi kapasitas venue dan bisa memantau antrean saat trafik memuncak. |
| **Budi (System Engineer / Reviewer Portofolio)** | Rekruiter teknis atau engineer yang mengevaluasi arsitektur TicketRush. | Menjalankan skenario *load testing* `k6`, melihat grafik Prometheus/Grafana, dan membuktikan bahwa sistem bebas *race condition* serta *overselling*. | Membutuhkan dokumentasi jelas, skrip uji yang *reproducible*, dan metrik observabilitas yang transparan. |

---

## 6. User Roles

| Role (`user_role` enum) | Deskripsi | Hak Akses Utama |
| :--- | :--- | :--- |
| **Guest (Unauthenticated)** | Pengunjung yang belum masuk akun. | Melihat landing page, daftar event berstatus `PUBLISHED`/`QUEUE_OPEN`/`ON_SALE`/`SOLD_OUT`, detail event, registrasi, dan login. |
| **`USER`** | Pengguna terautentikasi (pembeli tiket). | Bergabung ke Waiting Room, melihat status antrean, memilih kursi/kategori saat *admitted*, membuat reservasi, checkout, simulasi pembayaran, melihat/mengunduh e-ticket miliknya, mengelola notifikasi & preferensi push/email. |
| **`ADMIN`** | Administrator platform dan operator event. | Seluruh hak akses `USER` ditambah akses `/api/v1/admin/*`: CRUD event/kategori/kursi, transisi status event, konfigurasi *admission rate*, melihat semua order, melakukan check-in tiket, melihat *audit logs*, dan membuka *monitoring dashboard*. |

---

## 7. Terminology & Glossary

Istilah berikut bersifat **mengikat** dan wajib digunakan secara konsisten di seluruh dokumen teknis, skema database, endpoint API, dan kode sumber.

| Istilah | Definisi Teknis |
| :--- | :--- |
| **Event** | Acara yang menjual tiket (mis. konser, konferensi) dengan jadwal pembukaan antrean (`queue_open_at`) dan jadwal penjualan (`sale_start_at`). |
| **Ticket Category** | Pengelompokan tiket dalam sebuah event (mis. `VIP Seated`, `Festival Standing`) yang memiliki harga, kuota total, dan mode kursi (`SEATED` atau `GENERAL_ADMISSION`). |
| **Seat** | Unit kursi individual pada kategori bertipe `SEATED` (memiliki `section`, `row_label`, `seat_number`). |
| **Virtual Waiting Room** | Ruang tunggu virtual berbasis FIFO yang menampung pengguna sebelum diizinkan mengakses halaman pemilihan kursi/tiket. |
| **Queue Entry** | Rekaman partisipasi seorang pengguna pada Waiting Room suatu event, dilengkapi `queue_number` monotonik dan `queue_token`. |
| **Admission** | Izin masuk dari Waiting Room ke fase pembelian tiket, ditandai dengan penerbitan **Admission Token** yang memiliki masa berlaku terbatas (`admission_window_seconds`). |
| **Admission Rate** | Jumlah maksimum pengguna yang dipromosikan dari status `WAITING` menjadi `ADMITTED` per menit (dikonfigurasi per event). |
| **Seat Locking** | Penguncian sementara terhadap kursi atau kuota inventori di PostgreSQL agar tidak dapat diambil oleh pengguna lain selama proses reservasi. |
| **Reservation** | Komitmen sementara pemesanan tiket/kursi yang berlaku selama `reservation_ttl_seconds` (default `600` detik / 10 menit) sebelum checkout dan pembayaran selesai. |
| **Order** | Rekaman transaksi pembelian yang dibuat dari sebuah `Reservation` yang valid dan mengikat harga total. |
| **Payment Simulation** | Proses tiruan pembayaran tanpa gateway eksternal yang menghasilkan status `SUCCEEDED`, `FAILED`, atau `EXPIRED`. |
| **E-Ticket** | Tiket elektronik final yang diterbitkan secara asinkron setelah `Order` berstatus `PAID`, memuat `ticket_code` unik dan `qr_payload` bertanda tangan HMAC. |
| **Idempotency Key** | Nilai unik (UUID v4) yang dikirim klien pada header `Idempotency-Key` untuk menjamin operasi mutasi tidak dieksekusi lebih dari satu kali. |
| **Transactional Outbox** | Tabel PostgreSQL (`outbox_events`) yang menyimpan event domain dalam transaksi DB yang sama dengan perubahan state, lalu dipublikasikan ke BullMQ oleh *outbox publisher*. |
| **Dead-Letter Queue (DLQ)** | Antrean khusus (`dead-letter-queue`) yang menampung *background job* yang tetap gagal setelah seluruh percobaan *retry* habis. |
| **Modular Monolith** | Gaya arsitektur dengan satu basis kode monorepo dan satu database PostgreSQL, di mana modul domain terisolasi secara logis namun dijalankan dalam 4 proses terpisah (`web`, `api`, `worker`, `scheduler`). |

---

## 8. Key Initial Assumptions

Seluruh asumsi awal berikut didokumentasikan secara eksplisit dan juga dilacak pada `docs/PROJECT_STATUS.md`:

| ID Asumsi | Asumsi | Alasan | Dampak | Perlu Konfirmasi? |
| :--- | :--- | :--- | :--- | :--- |
| **ASM-01** | Spesifikasi *home server* Ubuntu adalah minimal `4 vCPU`, `8 GB RAM`, `50 GB SSD`. | Home server umumnya menggunakan mini PC / NUC / server kelas rumahan. | Membatasi alokasi memory container Docker, jumlah koneksi PostgreSQL, dan concurrency worker (`18_DEPLOYMENT.md`). | Ya (jika spesifikasi aktual berbeda) |
| **ASM-02** | Mata uang default sistem adalah `IDR` (Rupiah) disimpan sebagai `BIGINT` satuan terkecil (tanpa desimal). | Lokasi pengguna di Indonesia dan menghindari *floating-point rounding error*. | Seluruh kolom harga bertipe `BIGINT` (`price_amount`) dengan kolom `currency` default `'IDR'`. | Tidak (aman sebagai default) |
| **ASM-03** | Batas maksimum tiket per pengguna per event adalah `4` tiket (konfigurabel per event, default `4`). | Standar industri *ticketing* untuk mencegah *scalping* dalam simulasi. | Diterapkan pada validasi reservasi dan business rule `BR-014`. | Tidak |
| **ASM-04** | Pengiriman email pada mode simulasi/lokal menggunakan **Mailpit** (SMTP local catcher) yang dapat diganti ke SMTP nyata via *environment variable*. | Menghindari ketergantungan layanan SMTP berbayar saat pengembangan dan uji beban. | `Nodemailer` mengirim ke container `mailpit:1025` secara default, tetap mendukung SMTP eksternal. | Tidak |
| **ASM-05** | Target performa pada `02_SRS.md` dan `16_LOAD_TESTING.md` adalah target awal yang **harus divalidasi melalui pengujian aktual** dan bukan klaim kapasitas pra-pengujian. | Menghindari overclaim kapasitas *home server* sebelum `k6` dijalankan. | Laporan *load test* wajib mencantumkan hasil aktual terhadap batas threshold. | Tidak |
