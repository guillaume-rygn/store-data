// Daily snapshot: top 100 free/paid/grossing per country × genre, then Lookup stats
// for every app seen today. ~3 × 24 RSS calls + ~N/150 lookups per country.
//
//   COUNTRIES=us,fr GENRES=0,6013,6007 node src/collect.ts
//   COUNTRIES=all SHARD=3/12 node src/collect.ts     # every 12th storefront, see storefronts.ts
import { openDb, today } from "./db.ts";
import { fetchChart, lookup, sleep, GENRES, type Chart } from "./apple.ts";
import { saveLookups } from "./store.ts";
import { resolveCountries } from "./storefronts.ts";

const countries = resolveCountries(process.env.COUNTRIES);
const genres = process.env.GENRES ? process.env.GENRES.split(",").map(Number) : Object.keys(GENRES).map(Number);
const charts: Chart[] = ["free", "paid", "grossing"];
const day = process.env.DAY ?? today();
const RSS_DELAY_MS = 600;
const LOOKUP_DELAY_MS = 3500; // Lookup is throttled around ~20 calls/min
const LOOKUP_BATCH = 150;

const db = openDb();
const insSnap = db.prepare(
  "INSERT OR REPLACE INTO chart_snapshots (day, country, chart, genre, rank, app_id) VALUES (?, ?, ?, ?, ?, ?)",
);
const upsertApp = db.prepare(`
  INSERT INTO apps (app_id, bundle_id, name, developer, primary_genre, genre_name, release_date, url, icon, first_seen)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(app_id) DO UPDATE SET
    -- Localized fields: the US storefront is canonical, other countries only fill gaps.
    name = CASE WHEN ?11 THEN excluded.name ELSE COALESCE(apps.name, excluded.name) END,
    developer = CASE WHEN ?11 THEN excluded.developer ELSE COALESCE(apps.developer, excluded.developer) END,
    genre_name = CASE WHEN ?11 THEN COALESCE(excluded.genre_name, apps.genre_name) ELSE COALESCE(apps.genre_name, excluded.genre_name) END,
    icon = excluded.icon, primary_genre = COALESCE(excluded.primary_genre, apps.primary_genre)`);

let failures = 0;
for (const country of countries) {
  const seen = new Set<number>();
  for (const chart of charts) {
    for (const genre of genres) {
      try {
        const entries = await fetchChart(country, chart, genre);
        db.exec("BEGIN");
        for (const e of entries) {
          insSnap.run(day, country, chart, genre, e.rank, e.appId);
          upsertApp.run(e.appId, e.bundleId, e.name, e.developer, e.genreId, e.genreName,
            e.releaseDate?.slice(0, 10) ?? null, e.url, e.icon, day, country === "us" ? 1 : 0);
          seen.add(e.appId);
        }
        db.exec("COMMIT");
        console.log(`${country} ${chart.padEnd(8)} ${GENRES[genre] ?? genre}: ${entries.length}`);
      } catch (err) {
        failures++;
        console.error(`FAIL ${country} ${chart} ${genre}: ${err}`);
      }
      await sleep(RSS_DELAY_MS);
    }
  }

  const ids = [...seen];
  let got = 0;
  for (let i = 0; i < ids.length; i += LOOKUP_BATCH) {
    try {
      const results = await lookup(country, ids.slice(i, i + LOOKUP_BATCH));
      db.exec("BEGIN");
      saveLookups(db, day, country, results);
      db.exec("COMMIT");
      got += results.length;
    } catch (err) {
      failures++;
      console.error(`FAIL lookup ${country} batch ${i}: ${err}`);
    }
    await sleep(LOOKUP_DELAY_MS);
  }
  console.log(`${country}: ${ids.length} unique apps, ${got} lookups stored`);
}

db.close();
if (failures) {
  console.error(`${failures} request(s) failed`);
  process.exitCode = 1;
}
