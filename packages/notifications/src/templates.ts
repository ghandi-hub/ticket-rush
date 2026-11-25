import type { NotificationEventType, RenderedNotification } from './index.js';

// In-app templates per DOC-12 §3 (title/body copied verbatim).
// RESERVATION_EXPIRED has no template in DOC-12 §3; wording follows the
// existing worker stub, actionUrl follows the other reservation events.
interface InAppTemplate {
  title: (data: Record<string, unknown>) => string;
  body: (data: Record<string, unknown>) => string;
  actionUrl: (data: Record<string, unknown>) => string;
  email: boolean; // event belongs to email category (QUEUE_ADMITTED, PAYMENT_SUCCEEDED, TICKET_ISSUED)
}

const IN_APP_TEMPLATES: Record<NotificationEventType, InAppTemplate> = {
  QUEUE_ADMITTED: {
    title: (d) => `Giliran Anda Tiba! Masuk ke ${str(d.eventTitle)}`,
    body: (d) =>
      `Anda telah diterima dari ruang tunggu. Selesaikan pemilihan kursi sebelum ${str(d.expiresAtFormatted)}.`,
    actionUrl: (d) => `/events/${str(d.eventId)}/select`,
    email: true,
  },
  RESERVATION_EXPIRING: {
    title: (d) => `Reservasi Hampir Habis (${str(d.remainingMinutes)} menit tersisa)`,
    body: (d) =>
      `Segera selesaikan pembayaran untuk ${str(d.eventTitle)} sebelum kursi dilepaskan otomatis.`,
    actionUrl: (d) => `/checkout/${str(d.reservationId)}`,
    email: false,
  },
  RESERVATION_EXPIRED: {
    title: () => 'Reservasi Kedaluwarsa',
    body: () => 'Reservasi Anda telah kedaluwarsa dan kursi telah dilepaskan.',
    actionUrl: (d) => `/events/${str(d.eventId)}`,
    email: false,
  },
  PAYMENT_SUCCEEDED: {
    title: (d) => `Pembayaran Berhasil — Order ${str(d.orderNumber)}`,
    body: (d) =>
      `Pembayaran sebesar Rp ${str(d.totalAmountFormatted)} telah dikonfirmasi. E-ticket Anda sedang diterbitkan.`,
    actionUrl: (d) => `/dashboard/orders/${str(d.orderId)}`,
    email: true,
  },
  PAYMENT_FAILED: {
    title: (d) => `Simulasi Pembayaran Gagal — Order ${str(d.orderNumber)}`,
    body: () => 'Pembayaran gagal diproses. Anda dapat mencoba lagi sebelum waktu reservasi berakhir.',
    actionUrl: (d) => `/payment/${str(d.orderId)}`,
    email: false,
  },
  TICKET_ISSUED: {
    title: (d) => `E-Ticket Anda Siap! (${str(d.ticketCount)} Tiket)`,
    body: (d) =>
      `${str(d.ticketCount)} e-ticket untuk ${str(d.eventTitle)} telah diterbitkan dan siap digunakan.`,
    actionUrl: (d) => `/tickets?orderId=${str(d.orderId)}`,
    email: true,
  },
};

function str(value: unknown): string {
  return String(value ?? '');
}

export function hasEmailTemplate(eventType: NotificationEventType): boolean {
  return IN_APP_TEMPLATES[eventType]?.email ?? false;
}

// Simple responsive inline-CSS table layout per DOC-12 §5.
function emailHtml(title: string, body: string, actionUrl: string): string {
  return `<!DOCTYPE html>
<html lang="id">
  <body style="margin:0; padding:0; background-color:#f4f4f7;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7; padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%; max-width:600px; background-color:#ffffff; border-radius:8px; font-family:Arial, Helvetica, sans-serif;">
            <tr>
              <td style="padding:24px 32px; border-bottom:1px solid #eeeeee;">
                <span style="font-size:18px; font-weight:bold; color:#1a1a2e;">TicketRush</span>
              </td>
            </tr>
            <tr>
              <td style="padding:32px;">
                <h1 style="margin:0 0 16px; font-size:20px; color:#1a1a2e;">${escapeHtml(title)}</h1>
                <p style="margin:0 0 24px; font-size:14px; line-height:1.6; color:#4a4a68;">${escapeHtml(body)}</p>
                <a href="${escapeHtml(actionUrl)}" style="display:inline-block; padding:12px 24px; background-color:#4f46e5; color:#ffffff; text-decoration:none; border-radius:6px; font-size:14px; font-weight:bold;">Buka TicketRush</a>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px; border-top:1px solid #eeeeee; font-size:12px; color:#9a9ab0;">
                Email otomatis dari TicketRush. Pengiriman email tidak dijamin 100% instan.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function emailText(title: string, body: string, actionUrl: string): string {
  return `${title}\n\n${body}\n\nBuka: ${actionUrl}\n\nEmail otomatis dari TicketRush.`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTemplate(
  eventType: NotificationEventType,
  data: Record<string, unknown>,
): RenderedNotification {
  const template = IN_APP_TEMPLATES[eventType];
  if (!template) {
    throw new Error(`Unknown notification eventType: ${eventType}`);
  }

  const title = template.title(data);
  if (title.length > 160) {
    throw new Error(`Notification title exceeds 160 chars for ${eventType}`);
  }
  const body = template.body(data);
  const actionUrl = template.actionUrl(data);

  return {
    title,
    body,
    actionUrl,
    email: {
      subject: title,
      html: emailHtml(title, body, actionUrl),
      text: emailText(title, body, actionUrl),
    },
  };
}
