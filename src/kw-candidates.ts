// Generic keyword candidates: 1–3 word phrases that recur in the descriptive part of charting
// apps' names ("Lose It! – Calorie Counter" → "calorie counter") across distinct developers.
// Brands rarely recur across developers, so this yields descriptive search terms to rank.
//
//   node src/kw-candidates.ts us [MIN_DEVS=4] [LIMIT=600]   # prints one term per line
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { openDb } from "./db.ts";

const STOP = new Set(`a an the and or of for to in on with by your my you app apps de la le les des du et pour en avec
  un une ton ta tes votre vos mon ma mes free new best pro plus lite hd official app's 2025 2026 &`.split(/\s+/));

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC");
export function candidates(db: DatabaseSync, country: string, minDevs = 4, limit = 600): string[] {
  const day = (db.prepare("SELECT MAX(day) d FROM chart_snapshots WHERE country = ?").get(country) as any)?.d;
  const devsByTerm = new Map<string, Set<string>>();
  for (const a of db.prepare(`SELECT DISTINCT a.name, a.developer FROM chart_snapshots c JOIN apps a USING (app_id)
      WHERE c.day = ? AND c.country = ?`).iterate(day, country) as Iterable<any>) {
    const name = fold(String(a.name ?? ""));
    // Descriptive part: after the brand separator when there is one, else the whole name.
    const parts = name.split(/\s+[-–—|:]\s+|:\s*|\s[-–—]\s?/);
    const desc = parts.length > 1 ? parts.slice(1).join(" ") : parts[0];
    const words = desc.replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
    const seen = new Set<string>();
    for (let n = 1; n <= 3; n++) {
      for (let i = 0; i + n <= words.length; i++) {
        const g = words.slice(i, i + n);
        if (STOP.has(g[0]) || STOP.has(g[g.length - 1]) || g.some((w) => /^\d+$/.test(w)) || g.join("").length < 3) continue;
        seen.add(g.join(" "));
      }
    }
    for (const t of seen) {
      if (!devsByTerm.has(t)) devsByTerm.set(t, new Set());
      devsByTerm.get(t)!.add(String(a.developer));
    }
  }
  const ranked = [...devsByTerm].filter(([, d]) => d.size >= minDevs)
    // Prefer multi-word phrases ("habit tracker") over single words that they contain.
    .map(([t, d]) => ({ t, n: d.size, w: t.split(" ").length }))
    .sort((a, b) => b.n * (1 + 0.5 * (b.w - 1)) - a.n * (1 + 0.5 * (a.w - 1)));
  return ranked.slice(0, limit).map((r) => r.t);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [, , country = "us", min = "4", limit = "600"] = process.argv;
  console.log(candidates(openDb(), country.toLowerCase(), Number(min), Number(limit)).join("\n"));
}
