// Post-load integrity verification (docs/16 §4).
//
// Runs the four SQL invariants after a k6 run and writes a Markdown report to
// tests/load/reports/YYYYMMDD-scenario-<N>vu.md.
//
//   pnpm tsx tests/load/verify-integrity.ts 100
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = resolve(HERE, 'reports');
const SCENARIO = process.argv[2] ?? 'unknown';

const CONNECTION =
  process.env.DATABASE_URL ??
  'postgres://ticketrush:ticketrush@localhost:5433/ticketrush';

interface Check {
  name: string;
  sql: string;
  want: 'zero' | 'no-rows';
  label: string;
}

const checks: Check[] = [
  {
    name: 'available_quantity >= 0',
    label: 'Kategori dengan available_quantity negatif',
    sql: 'SELECT COUNT(*)::int AS n FROM ticket_categories WHERE available_quantity < 0',
    want: 'zero',
  },
  {
    name: 'no double-booked seats',
    label: 'Seat dengan lebih dari satu tiket aktif',
    sql: `SELECT COUNT(*)::int AS n FROM (
            SELECT seat_id FROM tickets
             WHERE seat_id IS NOT NULL AND status IN ('ISSUED','CHECKED_IN')
             GROUP BY seat_id HAVING COUNT(*) > 1
          ) dup`,
    want: 'zero',
  },
  {
    name: 'no orders stuck in PAID',
    label: "Order berstatus PAID (harus sudah TICKETS_ISSUED setelah worker selesai)",
    sql: "SELECT COUNT(*)::int AS n FROM orders WHERE status = 'PAID'",
    want: 'zero',
  },
  {
    name: 'no duplicate tickets per order item',
    label: 'Duplicate ticket untuk satu (order, item_sequence)',
    sql: `SELECT COUNT(*)::int AS n FROM (
            SELECT order_id, item_sequence FROM tickets
             GROUP BY order_id, item_sequence HAVING COUNT(*) > 1
          ) dup`,
    want: 'zero',
  },
];

async function main() {
  const client = new Client({ connectionString: CONNECTION });
  await client.connect();

  const seedPath = resolve(REPORT_DIR, 'seed.json');
  let seed: { slug?: string; eventId?: string; users?: unknown[] } = {};
  try {
    seed = JSON.parse(readFileSync(seedPath, 'utf8'));
  } catch {
    // Seed file is optional; the invariants are global.
  }

  const results: { label: string; value: number; pass: boolean }[] = [];
  for (const check of checks) {
    const { rows } = await client.query<{ n: number }>(check.sql);
    const value = Number(rows[0]?.n ?? 0);
    results.push({ label: check.label, value, pass: value === 0 });
  }

  const sold = seed.eventId
    ? await client.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM tickets WHERE event_id = $1 AND status IN ('ISSUED','CHECKED_IN')`,
        [seed.eventId],
      )
    : null;

  await client.end();

  mkdirSync(REPORT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const out = resolve(REPORT_DIR, `${stamp}-scenario-${SCENARIO}vu.md`);

  const allPass = results.every((r) => r.pass);
  const lines = [
    `# Load Test Integrity Report — ${SCENARIO} VUs`,
    '',
    `- Tanggal: ${new Date().toISOString()}`,
    `- Event: ${seed.slug ?? '-'} (${seed.eventId ?? '-'})`,
    `- Users seeded: ${seed.users?.length ?? 0}`,
    sold ? `- Tiket terbit untuk event ini: ${sold.rows[0]?.n ?? 0}` : '',
    '',
    '## Invarian (docs/16 §4)',
    '',
    ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} — ${r.label}: ${r.value}`),
    '',
    `**Hasil: ${allPass ? 'SEMUA INVARIAN LULUS' : 'ADA INVARIAN GAGAL'}**`,
    '',
  ].filter(Boolean);

  writeFileSync(out, lines.join('\n'));
  console.log(lines.join('\n'));
  if (!allPass) process.exit(1);
}

main().catch((err) => {
  console.error(`verify-integrity: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
