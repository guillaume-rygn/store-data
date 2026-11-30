// App Store product pages for charting apps: in-app purchase prices, rating histogram,
// "You Might Also Like", privacy labels (tracking = ad SDK signal), editorial features.
//
//   COUNTRIES=us,fr node src/pages.ts
//
// Targets every app in the latest charts of each country whose page is older than
// PAGES_REFRESH_DAYS (default 7), plus EXTRA_IDS=1,2,3. ~900 KB per page.
import { latestDay, openDb, today } from "./db.ts";
import { parsePage } from "./appstore-page.ts";
import { fetchText, runPool } from "./pool.ts";
import { resolveCountries } from "./storefronts.ts";

const countries = resolveCountries(process.env.COUNTRIES);
const REFRESH_DAYS = Number(process.env.PAGES_REFRESH_DAYS ?? 7);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 120);
const extra = (process.env.EXTRA_IDS ?? "").split(",").map(Number).filter(Boolean);
const day = process.env.DAY ?? today();

const db = openDb();
const ins = db.prepare(`INSERT OR REPLACE INTO app_pages (day, country, app_id, found, subtitle, iap, iap_min, iap_max,
  ratings_hist, similar, more_by_dev, privacy, tracks, featured, editors_choice, age_rating)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insReview = db.prepare(`INSERT OR IGNORE INTO reviews
  (country, app_id, review_id, updated, rating, version, author, title, content, fetched)
  VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`);
const deadline = Date.now() + MAX_MINUTES * 60_000;
const j = (v: unknown) => JSON.stringify(v);

let failures = 0, total = 0;
for (const country of countries) {
  const chartDay = latestDay(db, country);
  const ids = (db.prepare(`
    SELECT DISTINCT c.app_id FROM chart_snapshots c
    WHERE c.day = ? AND c.country = ? AND NOT EXISTS (
      SELECT 1 FROM app_pages p WHERE p.app_id = c.app_id AND p.country = c.country AND p.day > date(?, ?))
    ORDER BY c.rank`).all(chartDay ?? "", country, day, `-${REFRESH_DAYS} days`) as { app_id: number }[])
    .map((r) => r.app_id);
  const targets = [...new Set([...ids, ...extra])];
  console.log(`${country}: ${targets.length} pages to fetch`);
  const r = await runPool(targets, {
    concurrency: Number(process.env.CONCURRENCY ?? 4), delayMs: 250, deadline, label: `pages ${country}`,
    work: async (id) => {
      const { status, text } = await fetchText(`https://apps.apple.com/${country}/app/id${id}`);
      const p = status === 200 ? parsePage(text) : null;
      if (status === 200 && !p) throw new Error("page without server data");
      if (!p) {
        ins.run(day, country, id, 0, null, null, null, null, null, null, null, null, null, null, null, null);
        return;
      }
      const prices = p.iap.map(([, v]) => v);
      ins.run(day, country, id, 1, p.subtitle, j(p.iap), prices.length ? Math.min(...prices) : null,
        prices.length ? Math.max(...prices) : null, p.ratingsHist ? j(p.ratingsHist) : null, j(p.similar),
        j(p.moreByDev), j(p.privacy), "DATA_USED_TO_TRACK_YOU" in p.privacy ? 1 : 0, j(p.featured),
        p.editorsChoice ? 1 : 0, p.ageRating);
      for (const r of p.reviews) insReview.run(country, id, r.id, r.date, r.rating, r.author, r.title, r.content, day);
    },
  });
  failures += r.errors;
  total += targets.length;
}
db.close();
// A few dead pages are normal; fail only on a systematic problem.
if (failures > Math.max(10, total * 0.05)) process.exitCode = 1;
