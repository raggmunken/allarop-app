// Läser /app/data/images/student-preds.json {step, updated, preds:[{house,external_id,pred}]} -> tabell student_preds (visas på /verifiering, används ej).
import { readFileSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
const j = JSON.parse(readFileSync("/app/data/images/student-preds.json", "utf8")) as { step: number; updated: string; preds: { house: string; external_id: string; pred: string }[] };
await pool.query(`CREATE TABLE IF NOT EXISTS student_preds (house TEXT NOT NULL, external_id TEXT NOT NULL, pred TEXT, step INT NOT NULL, updated_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (house, external_id))`);
await pool.query(`DELETE FROM student_preds`); // tabellen speglar alltid senaste körningen (bara nya objekt)
let n = 0;
for (const p of j.preds) {
  await pool.query(`INSERT INTO student_preds (house, external_id, pred, step, updated_at) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (house, external_id) DO UPDATE SET pred=EXCLUDED.pred, step=EXCLUDED.step, updated_at=EXCLUDED.updated_at`, [p.house, p.external_id, p.pred, j.step, j.updated]);
  n++;
}
console.log(`student_preds: ${n} rader, steg ${j.step}`);
await pool.end(); process.exit(0);
