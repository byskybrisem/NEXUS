import { DatabaseSync } from "node:sqlite";
// Durable Object sql.exec(query, ...params).toArray() arayüzünü node:sqlite ile taklit eder (yalnız testler).
export function memorySql() {
  const db = new DatabaseSync(":memory:");
  return { exec(q, ...p) { const st = db.prepare(q); const rows = /^\s*(SELECT|INSERT|DELETE|UPDATE)/i.test(q) && /RETURNING|^\s*SELECT/i.test(q) ? st.all(...p) : (st.run(...p), []); return { toArray: () => rows }; } };
}
export const at = (s = 0) => new Date(Date.UTC(2026, 11, 5, 12, 0, s)).toISOString();
