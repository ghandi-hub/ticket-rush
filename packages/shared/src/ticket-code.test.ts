import { describe, expect, it } from 'vitest';
import { generateTicketCode } from './ticket-code.js';

describe('generateTicketCode', () => {
  it('matches TKT-YYYYMMDD-XXXXXXXX', () => {
    for (let i = 0; i < 3; i++) {
      expect(generateTicketCode()).toMatch(/^TKT-\d{8}-[A-Z0-9]{8}$/);
    }
  });

  it('is unique across 100 calls', () => {
    const codes = new Set(Array.from({ length: 100 }, () => generateTicketCode()));
    expect(codes.size).toBe(100);
  });
});
