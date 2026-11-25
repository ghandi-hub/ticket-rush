import { describe, expect, it } from 'vitest';
import {
  canonicalJsonString,
  canonicalSha256,
  decryptAdmissionToken,
  encryptAdmissionToken,
  generateAdmissionToken,
  loadKey,
  sha256Hex,
  signTicketQr,
  verifyTicketQr,
} from './crypto.js';

const HMAC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const AES_KEY = 'a'.repeat(64); // hex, 32 bytes

describe('canonicalJsonString / canonicalSha256', () => {
  it('sorts object keys recursively', () => {
    expect(canonicalJsonString({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('preserves array order', () => {
    expect(canonicalJsonString([3, 1, 2])).toBe('[3,1,2]');
  });

  it('is deterministic regardless of insertion order', () => {
    expect(canonicalJsonString({ x: 1, y: 2 })).toBe(canonicalJsonString({ y: 2, x: 1 }));
  });

  it('drops undefined values', () => {
    expect(canonicalJsonString({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('produces stable sha256 hash', () => {
    const h1 = canonicalSha256({ eventId: 'e1', items: [{ qty: 2 }] });
    const h2 = canonicalSha256({ items: [{ qty: 2 }], eventId: 'e1' });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs on different values', () => {
    expect(canonicalSha256({ a: 1 })).not.toBe(canonicalSha256({ a: 2 }));
  });

  it('sha256Hex matches known vector', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('ticket QR HMAC signer', () => {
  const parts = {
    ticketId: '0b8b6f2e-1111-4222-8333-444455556666',
    ticketCode: 'TKT-20260101-AB12CD34',
    eventId: '7e5d9c0a-aaaa-bbbb-cccc-ddddeeeeffff',
  };

  it('produces payload in v1:<ticket_id>:<ticket_code>:<event_id>:<hmac> format', () => {
    const payload = signTicketQr(parts, HMAC_KEY);
    const segments = payload.split(':');
    expect(segments).toHaveLength(5);
    expect(segments[0]).toBe('v1');
    expect(segments[1]).toBe(parts.ticketId);
    expect(segments[2]).toBe(parts.ticketCode);
    expect(segments[3]).toBe(parts.eventId);
    expect(segments[4]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verifies a genuine payload', () => {
    const payload = signTicketQr(parts, HMAC_KEY);
    const result = verifyTicketQr(payload, HMAC_KEY);
    expect(result.valid).toBe(true);
    expect(result.parts).toEqual(parts);
  });

  it('rejects tampered ticket code', () => {
    const payload = signTicketQr(parts, HMAC_KEY);
    const tampered = payload.replace(parts.ticketCode, 'TKT-20260101-ZZ99999');
    const result = verifyTicketQr(tampered, HMAC_KEY);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('BAD_MAC');
  });

  it('rejects wrong key', () => {
    const payload = signTicketQr(parts, HMAC_KEY);
    expect(verifyTicketQr(payload, 'f'.repeat(64)).valid).toBe(false);
  });

  it('rejects malformed payloads', () => {
    expect(verifyTicketQr('not-a-payload', HMAC_KEY).reason).toBe('MALFORMED');
    expect(
      verifyTicketQr(`v2:${parts.ticketId}:${parts.ticketCode}:${parts.eventId}:${'a'.repeat(64)}`, HMAC_KEY)
        .reason,
    ).toBe('BAD_VERSION');
    expect(
      verifyTicketQr(`v1:${parts.ticketId}:${parts.ticketCode}:${parts.eventId}:nothex`, HMAC_KEY)
        .reason,
    ).toBe('BAD_MAC');
  });

  it('is deterministic', () => {
    expect(signTicketQr(parts, HMAC_KEY)).toBe(signTicketQr(parts, HMAC_KEY));
  });
});

describe('AES-256-GCM admission token cipher', () => {
  it('round-trips plaintext', () => {
    const token = generateAdmissionToken();
    const encrypted = encryptAdmissionToken(token, AES_KEY);
    expect(decryptAdmissionToken(encrypted, AES_KEY)).toBe(token);
  });

  it('produces unique ciphertexts per call (random IV)', () => {
    const token = 'deadbeef';
    expect(encryptAdmissionToken(token, AES_KEY)).not.toBe(encryptAdmissionToken(token, AES_KEY));
  });

  it('rejects tampered ciphertext (auth tag)', () => {
    const encrypted = encryptAdmissionToken('secret-token', AES_KEY);
    const raw = Buffer.from(encrypted, 'base64');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 0x01; // flip one tag bit
    expect(() => decryptAdmissionToken(raw.toString('base64'), AES_KEY)).toThrow();
  });

  it('rejects wrong key', () => {
    const encrypted = encryptAdmissionToken('secret-token', AES_KEY);
    expect(() => decryptAdmissionToken(encrypted, 'b'.repeat(64))).toThrow();
  });

  it('rejects truncated ciphertext', () => {
    expect(() => decryptAdmissionToken(Buffer.from('short').toString('base64'), AES_KEY)).toThrow(
      'Invalid ciphertext length',
    );
  });

  it('generateAdmissionToken yields 256-bit hex', () => {
    expect(generateAdmissionToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('loadKey accepts raw passphrase (stretches to 32 bytes)', () => {
    expect(loadKey('some-passphrase')).toHaveLength(32);
    expect(loadKey('a'.repeat(64))).toHaveLength(32);
  });
});
