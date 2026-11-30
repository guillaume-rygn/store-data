// Details pass over the whole Play catalog for one or more countries: installs (bucket + exact),
// rating count/histogram, price, IAP range, ads flag, version… for every package, including the
// long tail that never charts. Two passes give install and rating-count deltas for any app.
// One details page per package (no batch endpoint on Play), so this is ~1 request per app.
//
// A pass is resumable: each worker owns a shard (catalog rowid % CONCURRENCY) and keeps a cursor;
// rerunning continues the unfinished pass. A finished pass younger than REFRESH_DAYS is skipped.
// All stats of a pass are stored under its start day. Similar / more-by-developer ids found on
// the pages join the catalog with higher rowids, so the same pass also crawls them.
//
//   SWEEP_COUNTRIES=us CONCURRENCY=8 MAX_MINUTES=340 node src/play/sweep.ts
//
// Workers share one backoff: any throttling answer doubles the delay for all of them;
// 15 consecutive failures stop the run.
import { openPlayDb, today } from "./schema.ts";
import { fetchDetails } from "./google.ts";
import { Backoff, attempt } from "./http.ts";
import { saveDetails, tx } from "./store.ts";

const countries = (process.env.SWEEP_COUNTRIES ?? "us").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 340);
const REFRESH_DAYS = Number(process.env.REFRESH_DAYS ?? 7);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 8);
const BASE_DELAY = Number(process.env.DELAY_MS ?? 400); // per worker, between requests
const MAX_STREAK = 15;
const BATCH = 100;

const db = openPlayDb();
const deadline = Date.now() + MAX_MINUTES * 60_000;
const nextRows = db.prepare(
  "SELECT rowid AS r, package FROM play_catalog WHERE rowid > ? AND rowid % ? = ? ORDER BY rowid LIMIT ?",
);
const saveCursor = db.prepare(
  "INSERT OR REPLACE INTO play_sweep_cursor (country, day, shard, last_rowid) VALUES (?, ?, ?, ?)",
);
const bump = db.prepare("UPDATE play_sweep_runs SET looked = looked + 1, found = found + ? WHERE country = ? AND day = ?");
const catalogSize = () => (db.prepare("SELECT COUNT(*) n FROM play_catalog").get() as any).n as number;
if (!catalogSize()) {
  console.error("play_catalog is empty: run src/play/collect.ts or src/play/catalog.ts first");
  process.exit(1);
}

// Returns the pass to run for this country, or null if a recent pass is finished.
function openPass(country: string): string | null {
  const last = db.prepare("SELECT * FROM play_sweep_runs WHERE country = ? ORDER BY day DESC LIMIT 1").get(country) as any;
  if (last && !last.finished && last.shards === CONCURRENCY) return last.day;
  if (last?.finished && Date.parse(today()) - Date.parse(last.day) < REFRESH_DAYS * 86400_000) return null;
  const day = today();
  db.prepare("INSERT OR REPLACE INTO play_sweep_runs (country, day, shards) VALUES (?, ?, ?)").run(country, day, CONCURRENCY);
  db.prepare("DELETE FROM play_sweep_cursor WHERE country = ? AND day = ?").run(country, day);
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
    (db.prepare("SELECT shard, last_rowid FROM play_sweep_cursor WHERE country = ? AND day = ?").all(country, day) as any[])
      .map((r) => [r.shard, r.last_rowid]),
  );
  const run = db.prepare("SELECT looked FROM play_sweep_runs WHERE country = ? AND day = ?").get(country, day) as any;
  const backoff = new Backoff(BASE_DELAY);
  let done = 0, found = 0, errors = 0, doneShards = 0;
  const started = Date.now();
  let lastLog = started;
  console.log(`${country}: pass ${day}${run.looked ? ` (resuming at ${run.looked})` : ""}, catalog ${catalogSize()}`);

  async function worker(shard: number) {
    let cursor = cursors.get(shard) ?? 0;
    while (!stopAll && Date.now() < deadline) {
      const rows = nextRows.all(cursor, CONCURRENCY, shard, BATCH) as { r: number; package: string }[];
      if (!rows.length) {
        doneShards++;
        return;
      }
      for (const row of rows) {
        if (stopAll || Date.now() >= deadline) return;
        let ok = false;
        const fetched = await attempt(backoff, `${country} ${row.package}`, async () => {
          const d = await fetchDetails(row.package, country);
          ok = d !== null;
          tx(db, () => {
            saveDetails(db, day!, country, row.package, d);
            saveCursor.run(country, day, shard, row.r);
            bump.run(ok ? 1 : 0, country, day);
          });
        });
        if (!fetched) {
          errors++;
          if (backoff.streak >= MAX_STREAK) stopAll = true;
          // Still advance: one broken page must not block the shard; a later pass retries it.
          saveCursor.run(country, day, shard, row.r);
        }
        cursor = row.r;
        done++;
        if (ok) found++;
        if (Date.now() - lastLog > 30_000) {
          lastLog = Date.now();
          const perMin = done / ((Date.now() - started) / 60000);
          console.log(`${new Date().toISOString().slice(11, 19)} ${country} ${run.looked + done}/${catalogSize()}, `
            + `${found} found, ${Math.round(perMin)} pages/min, delay ${Math.round(backoff.delay)}ms, ${errors} errors`);
        }
        await backoff.wait();
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
  const secs = (Date.now() - started) / 1000;
  console.log(`${country}: ${done} pages in ${Math.round(secs)}s (${(done / secs).toFixed(2)}/s), ${found} found, ${errors} errors`);
  if (doneShards === CONCURRENCY) {
    db.prepare("UPDATE play_sweep_runs SET finished = ? WHERE country = ? AND day = ?").run(today(), country, day);
    console.log(`done: ${country} pass ${day} finished`);
  } else {
    console.log(`paused: ${country} pass ${day} (${stopAll ? "too many errors" : "time limit"}); rerun to resume`);
  }
}
db.close();
if (stopAll) process.exitCode = 1;
