// Hämtar+krymper (448 px, samma som klassningen) bilden för varje rad i ids.jsonl -> /app/data/images/train-img/{house}__{id}.jpg
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";
const dir = "/app/data/images/train-img"; mkdirSync(dir, { recursive: true });
const rows = readFileSync("/app/data/images/ids.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l) as { house: string; external_id: string; image_url: string });
let ok = 0, fail = 0, i = 0;
const fn = (r: { house: string; external_id: string }) => `${dir}/${`${r.house}__${r.external_id}`.replace(/[^A-Za-z0-9_.-]/g, "_")}.jpg`;
async function worker() {
  for (;;) {
    const r = rows[i++]; if (!r) return;
    if (existsSync(fn(r))) { ok++; continue; }
    try {
      const u = await toVisionDataUrl(r.image_url);
      if (u.startsWith("data:")) { writeFileSync(fn(r), Buffer.from(u.split(",")[1]!, "base64")); ok++; } else fail++;
    } catch { fail++; }
    if ((ok + fail) % 500 === 0) console.log(`${new Date().toISOString()} ok=${ok} fail=${fail} / ${rows.length}`);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
console.log(`KLART ok=${ok} fail=${fail}`);
process.exit(0);
