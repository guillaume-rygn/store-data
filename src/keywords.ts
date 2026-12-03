// App Store keywords of a storefront, from public sources:
//  1. Autocomplete: suggestions for every 1-2 letter prefix (and other scripts' first characters);
//     the shortest prefix that suggests a term gives a 1-100 popularity proxy.
//  2. Organic search ranks (iTunes Search API, top 50) of the HINT_TOP best suggestions and of
//     CANDIDATES generic terms recurring in charting apps' names (needs today's charts: collect.ts first).
//
//   COUNTRIES=us,fr node src/keywords.ts
//   KEYWORDS="habit tracker" COUNTRIES=us node src/keywords.ts
import { readFileSync } from "node:fs";
import { openDb, today } from "./db.ts";
import { createKeywordSchema } from "./kw-schema.ts";
import { fetchText, runPool } from "./pool.ts";
import { candidates } from "./kw-candidates.ts";
import { rankTerm } from "./search-rank.ts";

if (process.argv.length > 2) throw new Error("no arguments: settings are environment variables (see the top of this file)");
const countries = (process.env.COUNTRIES ?? "us").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const extra = (process.env.KEYWORDS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const day = process.env.DAY ?? today();
const HINT_TOP = Number(process.env.HINT_TOP ?? 300);
// Generic terms taken from charting apps' names (kw-candidates.ts): ranked and probed too.
const CANDIDATES = Number(process.env.CANDIDATES ?? 300);
// Longest prefix probed for an explicit term: past ~6 letters the popularity score is ~0 anyway.
const PROBE_MAX = Number(process.env.HINT_PROBE_MAX ?? 12);
const db = openDb();
createKeywordSchema(db);
let failures = 0;

// Storefront ids with their language (autocomplete follows the storefront language).
const STOREFRONTS: Record<string, string> = Object.fromEntries(Object.entries({
  us: "143441-1", cn: "143465-19", jp: "143462-9", gb: "143444-2", kr: "143466-13", de: "143443-4", fr: "143442-3",
  ca: "143455-6", au: "143460-27", br: "143503-15", it: "143450-7", es: "143454-8", mx: "143468-28", nl: "143452-10",
  tw: "143470-18", in: "143467-2", ru: "143469-16", tr: "143480-25", se: "143456-17", ch: "143459-57", sa: "143479-2",
  ae: "143481-2", hk: "143463-45", id: "143476-2", pl: "143478-2",
}).map(([c, id]) => [c, `${id},29`]));

// First characters of the charting apps' names in other scripts (kana, hangul, Cyrillic, Arabic, Chinese…),
// with their frequency relative to the commonest one: prefixes to probe besides a–z.
function otherScripts(country: string): Map<string, number> {
  const n = new Map<string, number>();
  for (const a of db.prepare(`SELECT DISTINCT a.name FROM chart_snapshots s JOIN apps a USING (app_id)
      WHERE s.country = ? AND s.day = (SELECT MAX(day) FROM chart_snapshots WHERE country = ?)`).all(country, country) as any[])
    for (const w of new Set(String(a.name ?? "").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).map((w) => [...w][0])))
      if (w && /\p{L}/u.test(w) && !/[a-z]/.test(fold(w))) n.set(w, (n.get(w) ?? 0) + 1);
  const top = [...n].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1]).slice(0, 200);
  return new Map(top.map(([w, c]) => [w, c / top[0][1]]));
}

async function hints(country: string, term: string): Promise<string[]> {
  const { status, text } = await fetchText(
    `https://search.itunes.apple.com/WebObjects/MZSearchHints.woa/wa/hints?clientApplication=Software&term=${encodeURIComponent(term)}`,
    { headers: { "X-Apple-Store-Front": STOREFRONTS[country] } });
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return [...text.matchAll(/<key>term<\/key>\s*<string>([^<]*)<\/string>/g)]
    .map((m) => m[1].replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&").toLowerCase());
}
const fold = (x: string | null) => (x ?? "").normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase();
const words = (x: string) => x.replace(/[^a-z0-9]+/g, " ").trim();
// Position among a prefix's suggestions only ranks terms sharing that prefix, and "cz" is
// typed far less than "ph". Two-letter prefixes are weighted by how often app names start
// with them, relative to the commonest pair for that letter (bigrams.json, from 1.7M names).
const BIGRAMS: Record<string, number> = JSON.parse(readFileSync(new URL("./bigrams.json", import.meta.url), "utf8"));
const hintScore = (prefix: string, pos: number, scripts?: Map<string, number>) => {
  const base = 100 - 18 * (prefix.length - 1) - 2 * pos;
  const other = scripts?.get([...prefix][0]);
  const w = other != null ? other : prefix.length >= 2 ? BIGRAMS[fold(prefix).slice(0, 2)] ?? 1 : 1;
  return Math.max(1, Math.min(100, Math.round(base * Math.sqrt(w))));
};

const insHint = db.prepare(`INSERT INTO keyword_hints (day, country, term, min_prefix, position, score)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(day, country, term) DO UPDATE SET
  min_prefix = excluded.min_prefix, position = excluded.position, score = excluded.score
  WHERE excluded.score > keyword_hints.score`);
for (const country of countries) {
  if (!STOREFRONTS[country]) { console.log(`${country}: no storefront id, skipping autocomplete`); continue; }
  const letters = "abcdefghijklmnopqrstuvwxyz".split("");
  const scripts = otherScripts(country);
  const prefixes = [...scripts.keys(), ...letters, ...letters.flatMap((a) => letters.map((b) => a + b))];
  // Rebuilt from scratch: a re-run must replace the day's scores, not only raise them.
  db.prepare("DELETE FROM keyword_hints WHERE day = ? AND country = ?").run(day, country);
  const r = await runPool(prefixes, {
    concurrency: 2, delayMs: 300, label: `hints ${country}`,
    work: async (p) => {
      const terms = await hints(country, p);
      terms.forEach((t, i) => insHint.run(day, country, t, p.length, i, hintScore(p, i, scripts)));
    },
  });
  // Generic candidates and terms asked for explicitly: probe longer prefixes until they get suggested.
  const known = new Set((db.prepare("SELECT term FROM keyword_hints WHERE day = ? AND country = ?").all(day, country) as any[]).map((x) => x.term));
  const probe = [...new Set([...extra, ...candidates(db, country, 4, CANDIDATES)])].filter((t) => !known.has(t));
  const p = await runPool(probe, {
    concurrency: 2, delayMs: 300, label: `probe ${country}`,
    work: async (term) => {
      for (let k = 2; k <= Math.min(term.length, PROBE_MAX); k++) {
        const i = (await hints(country, term.slice(0, k))).indexOf(term);
        if (i >= 0) { insHint.run(day, country, term, k, i, hintScore(term.slice(0, k), i, scripts)); break; }
        await new Promise((ok) => setTimeout(ok, 300));
      }
    },
  });
  failures += p.errors > Math.max(5, probe.length * 0.05) ? 1 : 0;
  const n = (db.prepare("SELECT COUNT(*) n FROM keyword_hints WHERE day = ? AND country = ?").get(day, country) as any).n;
  console.log(`${country}: ${n} autocomplete terms`);
  failures += r.errors > prefixes.length * 0.05 ? 1 : 0;
}

for (const country of countries) {
  const done = new Set((db.prepare("SELECT DISTINCT term FROM keyword_ranks WHERE day = ? AND country = ? AND rating_count IS NOT NULL")
    .all(day, country) as { term: string }[]).map((r) => r.term));
  // Most top autocomplete terms are brands (navigational, nothing to win). Skip a term that is
  // the short name of a charting app whose developer shares a word with it ("planet fitness"
  // → Planet Fitness Holdings), so the ranking budget goes to more terms.
  const brands = new Map<string, string[]>();
  for (const a of db.prepare(`SELECT DISTINCT a.name, a.developer FROM chart_snapshots s JOIN apps a USING (app_id)
      WHERE s.country = ? AND s.day = (SELECT MAX(day) FROM chart_snapshots WHERE country = ?)`).all(country, country) as any[]) {
    const k = words(fold(a.name).split(/\s+[-–—|:]\s*|:\s*/)[0]);
    brands.set(k, [...(brands.get(k) ?? []), fold(a.developer)]);
  }
  const isBrand = (term: string) => {
    const t = words(fold(term));
    return (brands.get(t) ?? []).some((dev) => t.split(" ").some((w) => w.length > 1 && dev.includes(w)));
  };
  const hintRows = db.prepare("SELECT term FROM keyword_hints WHERE day = ? AND country = ? ORDER BY score DESC, term")
    .all(day, country) as { term: string }[];
  const kept = hintRows.map((r) => r.term).filter((t) => !isBrand(t));
  const terms = [...new Set([...extra, ...kept.slice(0, HINT_TOP), ...candidates(db, country, 4, CANDIDATES).filter((t) => !isBrand(t))])].filter((t) => !done.has(t));
  console.log(`${country}: ranking ${terms.length} terms (${hintRows.length - kept.length} brand terms skipped)`);
  // The Search API is throttled around 20 calls/min per IP.
  const r = await runPool(terms, {
    concurrency: 1, delayMs: 2500, label: `search ${country}`,
    work: async (term) => { await rankTerm(db, day, country, term); },
  });
  failures += r.errors > Math.max(5, terms.length * 0.05) ? 1 : 0;
}
db.close();
if (failures) process.exitCode = 1;
