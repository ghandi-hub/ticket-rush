// HMAC QR signer, AES-256-GCM admission token cipher, canonical SHA-256 hash.
// Node crypto only, no external dependencies.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
  type BinaryLike,
} from 'node:crypto';

export const QR_PAYLOAD_VERSION = 'v1';
export const AES_KEY_BYTES = 32; // AES-256
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;

// ---------------------------------------------------------------------------
// Key management

/** Decode a hex or base64 env key to exactly 32 bytes; otherwise derive via SHA-256. */
export function loadKey(raw: string, expectedBytes = AES_KEY_BYTES): Buffer {
  const trimmed = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
    key = Buffer.from(trimmed, 'hex');
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'base64');
  }
  if (!key || key.length !== expectedBytes) {
    // Accept any passphrase: deterministically stretch to the required length.
    key = createHash('sha256').update(trimmed, 'utf8').digest();
  }
  return key;
}

// ---------------------------------------------------------------------------
// Canonical SHA-256 hashing

/**
 * Canonical JSON: keys sorted recursively, no whitespace, array order preserved.
 * Used for request_hash and any payload fingerprinting.
 */
export function canonicalJsonString(value: unknown): string {
  const write = (v: unknown): string => {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') {
      return JSON.stringify(v);
    }
    if (typeof v === 'string') return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(write).join(',')}]`;
    if (v instanceof Date) return JSON.stringify(v.toISOString());
    if (typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>)
        .filter(([, val]) => val !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${write(val)}`).join(',')}}`;
    }
    // functions etc: stringify as null
    return 'null';
  };
  return write(value);
}

export function canonicalSha256(value: unknown): string {
  return createHash('sha256').update(canonicalJsonString(value), 'utf8').digest('hex');
}

export function sha256Hex(input: BinaryLike | string): string {
  return createHash('sha256').update(input as string | Uint8Array).digest('hex');
}

// ---------------------------------------------------------------------------
// HMAC QR signer (docs/05_DATABASE.md §4.12)
// Format: v1:<ticket_id>:<ticket_code>:<event_id>:<hmac_sha256_hex>

export interface TicketQrParts {
  ticketId: string;
  ticketCode: string;
  eventId: string;
}

function qrSigningBase({ ticketId, ticketCode, eventId }: TicketQrParts): string {
  return `${QR_PAYLOAD_VERSION}:${ticketId}:${ticketCode}:${eventId}`;
}

export function signTicketQr(parts: TicketQrParts, hmacKey: string | Buffer): string {
  const key = typeof hmacKey === 'string' ? loadKey(hmacKey) : hmacKey;
  const mac = createHmac('sha256', key).update(qrSigningBase(parts), 'utf8').digest('hex');
  return `${qrSigningBase(parts)}:${mac}`;
}

export interface QrVerifyResult {
  valid: boolean;
  parts?: TicketQrParts;
  reason?: 'MALFORMED' | 'BAD_VERSION' | 'BAD_MAC';
}

export function verifyTicketQr(payload: string, hmacKey: string | Buffer): QrVerifyResult {
  const segments = payload.split(':');
  if (segments.length !== 5) return { valid: false, reason: 'MALFORMED' };
  const [version, ticketId, ticketCode, eventId, mac] = segments as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (version !== QR_PAYLOAD_VERSION) return { valid: false, reason: 'BAD_VERSION' };
  if (!/^[0-9a-f]{64}$/.test(mac)) return { valid: false, reason: 'BAD_MAC' };
  const key = typeof hmacKey === 'string' ? loadKey(hmacKey) : hmacKey;
  const expected = createHmac('sha256', key)
    .update(`${version}:${ticketId}:${ticketCode}:${eventId}`, 'utf8')
    .digest('hex');
  const ok = timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(expected, 'hex'));
  if (!ok) return { valid: false, reason: 'BAD_MAC' };
  return { valid: true, parts: { ticketId, ticketCode, eventId } };
}

// ---------------------------------------------------------------------------
// AES-256-GCM admission token cipher
// Output format: base64(iv || ciphertext || authtag)

export function encryptAdmissionToken(plaintext: string, key: string | Buffer): string {
  const k = typeof key === 'string' ? loadKey(key) : key;
  if (k.length !== AES_KEY_BYTES) throw new Error('AES key must be 32 bytes');
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', k, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ciphertext, tag]).toString('base64');
}

export function decryptAdmissionToken(encoded: string, key: string | Buffer): string {
  const k = typeof key === 'string' ? loadKey(key) : key;
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length < GCM_IV_BYTES + GCM_TAG_BYTES) throw new Error('Invalid ciphertext length');
  const iv = raw.subarray(0, GCM_IV_BYTES);
  const tag = raw.subarray(raw.length - GCM_TAG_BYTES);
  const ciphertext = raw.subarray(GCM_IV_BYTES, raw.length - GCM_TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', k, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Admission token: random 256-bit value; hash stored in DB (token_hash, CHAR(64)). */
export function generateAdmissionToken(): string {
  return randomBytes(32).toString('hex');
}
