// Most recent customer reviews (public RSS, 50 per page, 10 pages max) for the
// REVIEW_APPS best-ranked charting apps (default 300). Reviews accumulate across runs
// (deduped by review id); REVIEW_PAGES=10 backfills up to 500 per app.
//
// The feed has a tight rolling quota per IP: a few hundred fast calls get 403s for
// minutes, so this runs one call every ~4 s. Product pages (pages.ts) also store a
// handful of reviews for every charting app.
//
//   COUNTRIES=us,fr REVIEW_APPS=300 node src/reviews.ts
import { latestDay, openDb, today } from "./db.ts";
import { fetchText, runPool } from "./pool.ts";
import { resolveCountries } from "./storefronts.ts";

const countries = resolveCountries(process.env.COUNTRIES);
const PAGES = Math.min(Number(process.env.REVIEW_PAGES ?? 1), 10);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 60);
const extra = (process.env.EXTRA_IDS ?? "").split(",").map(Number).filter(Boolean);
const day = process.env.DAY ?? today();

const db = openDb();
const ins = db.prepare(`INSERT OR IGNORE INTO reviews
  (country, app_id, review_id, updated, rating, version, author, title, content, fetched)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const deadline = Date.now() + MAX_MINUTES * 60_000;

let failures = 0, total = 0;
for (const country of countries) {
  const ids = (db.prepare(`SELECT app_id FROM chart_snapshots WHERE day = ? AND country = ?
    GROUP BY app_id ORDER BY MIN(rank + (genre != 0) * 50) LIMIT ?`)
    .all(latestDay(db, country) ?? "", country, Number(process.env.REVIEW_APPS ?? 300)) as { app_id: number }[])
    .map((r) => r.app_id);
  const jobs = [...new Set([...ids, ...extra])].flatMap((id) =>
    Array.from({ length: PAGES }, (_, i) => ({ id, page: i + 1 })));
  console.log(`${country}: ${jobs.length} review pages to fetch`);
  let stored = 0;
  const r = await runPool(jobs, {
    concurrency: Number(process.env.CONCURRENCY ?? 1), delayMs: Number(process.env.DELAY_MS ?? 4000), deadline, label: `reviews ${country}`,
    work: async ({ id, page }) => {
      const { status, text } = await fetchText(
        `https://itunes.apple.com/${country}/rss/customerreviews/page=${page}/id=${id}/sortby=mostrecent/json`);
      if (status !== 200) return; // app gone from this storefront
      let entries = JSON.parse(text)?.feed?.entry ?? [];
      if (!Array.isArray(entries)) entries = [entries];
      db.exec("BEGIN");
      for (const e of entries) {
        if (!e?.["im:rating"]) continue; // old feeds put the app itself first
        stored += Number(ins.run(country, id, Number(e.id?.label), e.updated?.label ?? null, Number(e["im:rating"].label),
          e["im:version"]?.label ?? null, e.author?.name?.label ?? null, e.title?.label ?? null,
          e.content?.label ?? null, day).changes);
      }
      db.exec("COMMIT");
    },
  });
  console.log(`${country}: ${stored} new reviews`);
  failures += r.errors;
  total += jobs.length;
}
db.close();
if (failures > Math.max(10, total * 0.05)) process.exitCode = 1;
