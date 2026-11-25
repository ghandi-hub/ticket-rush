export function generateTicketCode(): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const r = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `TKT-${d}-${r}`;
}
