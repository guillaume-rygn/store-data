// Full Lookup pass over the catalog for one or more countries: metadata + rating
// count for every app, including the long tail that never charts. Two passes give
// the rating-count delta, i.e. a download estimate for any app.
//
// A pass is resumable: each worker owns a shard (app_id % CONCURRENCY) and keeps a
// cursor; rerunning continues the unfinished pass. A finished pass younger than
// REFRESH_DAYS is skipped. All stats of a pass are stored under its start day.
//
//   SWEEP_COUNTRIES=us,gb CONCURRENCY=12 node src/sweep.ts
//
// Workers share one backoff: any throttling error doubles the delay for all of them.
import { openDb, today } from "./db.ts";
import { lookup, sleep } from "./apple.ts";
import { saveLookups } from "./store.ts";
import { resolveCountries } from "./storefronts.ts";

const countries = resolveCountries(process.env.SWEEP_COUNTRIES ?? process.env.SWEEP_COUNTRY);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 600);
const REFRESH_DAYS = Number(process.env.REFRESH_DAYS ?? 7);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 12);
const BASE_DELAY = Number(process.env.LOOKUP_DELAY_MS ?? 1500); // per worker, between calls
const BATCH = 150;

const db = openDb();
const deadline = Date.now() + MAX_MINUTES * 60_000;
const nextIds = db.prepare(
  "SELECT app_id FROM catalog WHERE app_id > ? AND app_id % ? = ? ORDER BY app_id LIMIT ?",
);
const saveCursor = db.prepare(
  "INSERT OR REPLACE INTO sweep_cursor (country, day, shard, last_app_id) VALUES (?, ?, ?, ?)",
);
const catalogSize = (db.prepare("SELECT COUNT(*) n FROM catalog").get() as any).n;
if (!catalogSize) {
  console.error("catalog is empty: run `npm run catalog` (or import a catalog export) first");
  process.exit(1);
}

// Returns the pass to run for this country, or null if a recent pass is finished.
function openPass(country: string): string | null {
  const last = db.prepare("SELECT * FROM sweep_runs WHERE country = ? ORDER BY day DESC LIMIT 1").get(country) as any;
  if (last && !last.finished && last.shards === CONCURRENCY) return last.day;
  if (last?.finished && Date.parse(today()) - Date.parse(last.day) < REFRESH_DAYS * 86400_000) return null;
  const day = today();
  db.prepare("INSERT OR REPLACE INTO sweep_runs (country, day, shards) VALUES (?, ?, ?)").run(country, day, CONCURRENCY);
  db.prepare("DELETE FROM sweep_cursor WHERE country = ? AND day = ?").run(country, day);
  return day;
}

let stopAll = false;
for (const country of countries) {
  if (stopAll || Date.now() >= deadline) break;
  const day = openPass(country);
  if (!day) {
    console.log(`${country}: pass younger than ${REFRESH_DAYS} days already finished, skipping`);
    continue;
  }
  const cursors = new Map<number, number>(
    (db.prepare("SELECT shard, last_app_id FROM sweep_cursor WHERE country = ? AND day = ?").all(country, day) as any[])
      .map((r) => [r.shard, r.last_app_id]),
  );
  const run = db.prepare("SELECT looked, found FROM sweep_runs WHERE country = ? AND day = ?").get(country, day) as any;
  let looked = run.looked, found = run.found, calls = 0, errors = 0, consecutiveErrors = 0;
  let delayMs = BASE_DELAY;
  let doneShards = 0;
  const started = Date.now();
  const startLooked = looked;
  console.log(`${country}: pass ${day}${looked ? ` (resuming at ${looked})` : ""}, catalog ${catalogSize}`);

  async function worker(shard: number) {
    let cursor = cursors.get(shard) ?? 0;
    while (!stopAll && Date.now() < deadline) {
      const ids = (nextIds.all(cursor, CONCURRENCY, shard, BATCH) as any[]).map((r) => r.app_id);
      if (!ids.length) {
        doneShards++;
        return;
      }
      try {
        const results = await lookup(country, ids);
        cursor = ids[ids.length - 1];
        db.exec("BEGIN");
        saveLookups(db, day!, country, results);
        saveCursor.run(country, day, shard, cursor);
        looked += ids.length;
        found += results.length;
        db.prepare("UPDATE sweep_runs SET looked = ?, found = ? WHERE country = ? AND day = ?").run(looked, found, country, day);
        db.exec("COMMIT");
        calls++;
        consecutiveErrors = 0;
        delayMs = Math.max(BASE_DELAY, delayMs * 0.97);
        if (calls % 50 === 0) {
          const perMin = (looked - startLooked) / ((Date.now() - started) / 60000);
          console.log(`${new Date().toISOString().slice(11, 19)} ${country} ${looked}/${catalogSize} looked up, `
            + `${found} found, ${Math.round(perMin)} apps/min, delay ${Math.round(delayMs)}ms, ${errors} errors`);
        }
      } catch (err) {
        errors++;
        consecutiveErrors++;
        delayMs = Math.min(120_000, delayMs * 2);
        console.error(`${country} lookup failed (${errors}), shared delay now ${Math.round(delayMs)}ms: ${err}`);
        if (consecutiveErrors >= 15) stopAll = true;
      }
      await sleep(delayMs);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
  if (doneShards === CONCURRENCY) {
    db.prepare("UPDATE sweep_runs SET finished = ? WHERE country = ? AND day = ?").run(today(), country, day);
    console.log(`done: ${country} pass ${day} finished, ${looked} looked up, ${found} found, ${errors} errors`);
  } else {
    console.log(`paused: ${country} pass ${day} at ${looked}/${catalogSize} (${stopAll ? "too many errors" : "time limit"}); rerun to resume`);
  }
}
db.close();
if (stopAll) process.exitCode = 1;
