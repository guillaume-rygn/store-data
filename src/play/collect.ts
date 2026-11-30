// Daily Google Play snapshot: top free / paid / grossing (up to 200 ranks) per country × category,
// then one details page per unique charted package (exact installs, rating count, histogram, ads…).
// Chart entries already carry the per-country fields (rating avg, price, IAP range, installs bucket),
// stored as source=chart rows; details are fetched once per package (global numbers), in
// DETAILS_COUNTRY when the app is available there, else in the first country it charted in.
//
//   COUNTRIES=us,fr CATEGORIES=APPLICATION,GAME MAX_MINUTES=60 node src/play/collect.ts
//   DETAILS=0 …    charts only
import { openPlayDb, today } from "./schema.ts";
import { fetchChart, fetchDetails, CATEGORIES, COLLECTIONS, type Collection } from "./google.ts";
import { runPool } from "./http.ts";
import { saveChart, saveDetails, tx } from "./store.ts";
import { resolveCountries } from "../storefronts.ts";

const list = (v: string | undefined) => v?.split(",").map((s) => s.trim()).filter(Boolean);
const countries = resolveCountries(process.env.COUNTRIES); // "major", "us,fr"…; SHARD=i/n
const categories = (list(process.env.CATEGORIES) ?? CATEGORIES).map((s) => s.toUpperCase());
const collections = (list(process.env.COLLECTIONS) ?? COLLECTIONS) as Collection[];
const DETAILS = process.env.DETAILS !== "0";
const DETAILS_COUNTRY = (process.env.DETAILS_COUNTRY ?? "us").toLowerCase();
const MAX_DETAILS = Number(process.env.MAX_DETAILS ?? Infinity);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 300);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const DELAY_MS = Number(process.env.DELAY_MS ?? 500); // per worker, between requests
const day = process.env.DAY ?? today();
const deadline = Date.now() + MAX_MINUTES * 60_000;

const db = openPlayDb();
let failures = 0;

const jobs = countries.flatMap((country) =>
  collections.flatMap((collection) => categories.map((category) => ({ country, collection, category }))));
const firstCountry = new Map<string, string>();
const charts = await runPool(jobs, {
  concurrency: CONCURRENCY, delayMs: DELAY_MS, deadline, label: "charts",
  work: async (j) => {
    const entries = await fetchChart(j.country, j.collection, j.category);
    tx(db, () => saveChart(db, day, j.country, j.collection, j.category, entries));
    for (const e of entries) if (!firstCountry.has(e.pkg)) firstCountry.set(e.pkg, j.country);
    console.log(`${j.country} ${j.collection.padEnd(15)} ${j.category}: ${entries.length}`);
  },
});
failures += charts.errors + (jobs.length - charts.done);
console.log(`charts: ${firstCountry.size} unique packages`);

if (DETAILS && !charts.stopped) {
  // Skip packages already detailed today (rerun after a timeout resumes).
  const doneToday = db.prepare("SELECT 1 FROM play_catalog WHERE package = ? AND last_details = ?");
  const todo = [...firstCountry.keys()].filter((p) => !doneToday.get(p, day)).slice(0, MAX_DETAILS);
  const details = await runPool(todo, {
    concurrency: CONCURRENCY, delayMs: DELAY_MS, deadline, label: "details",
    work: async (pkg) => {
      let country = countries.includes(DETAILS_COUNTRY) ? DETAILS_COUNTRY : firstCountry.get(pkg)!;
      let d = await fetchDetails(pkg, country);
      if (!d && country !== firstCountry.get(pkg)) {
        country = firstCountry.get(pkg)!;
        d = await fetchDetails(pkg, country);
      }
      tx(db, () => saveDetails(db, day, country, pkg, d));
    },
  });
  failures += details.errors + (todo.length - details.done);
}

db.close();
if (failures) {
  console.error(`${failures} request(s) failed or skipped (time limit)`);
  process.exitCode = 1;
}
