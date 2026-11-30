// Dump collected Google Play data to compact .csv.gz files (the unit stored as release assets).
//
//   node src/play/export.ts charts [DAY]     -> play-charts-, play-chartstats-, play-apps-CC-DAY.csv.gz (CC: us+fr…)
//   node src/play/export.ts sweep CC [DAY]   -> play-stats-CC-DAY.csv.gz (latest finished pass by default)
//   node src/play/export.ts catalog          -> play-catalog-TODAY.csv.gz + play-apps-TODAY.csv.gz
//
// Files land in EXPORT_DIR (default data/exports); their paths are printed, one per line.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openPlayDb, today } from "./schema.ts";
import { writeCsvGz } from "../csv.ts";

export const STAT_COLUMNS = [
  "day", "country", "package", "title", "developer", "category", "installs_min", "installs_exact",
  "rating_avg", "rating_count", "review_count", "ratings_hist", "price", "currency", "iap_min", "iap_max",
  "contains_ads", "version", "updated", "source",
];
export const APP_COLUMNS = [
  "package", "title", "developer", "developer_id", "category", "genre", "released", "content_rating", "icon",
  "similar", "more_by_dev", "first_seen", "last_seen",
];
const STATS_SQL = `
  SELECT s.day, s.country, s.package, a.title, a.developer, a.category, s.installs_min, s.installs_exact,
         s.rating_avg, s.rating_count, s.review_count, s.ratings_hist, s.price, s.currency, s.iap_min, s.iap_max,
         s.contains_ads, s.version, s.updated, s.source
  FROM play_stats s LEFT JOIN play_apps a USING (package)`;

const [kind, ...args] = process.argv.slice(2);
const dir = process.env.EXPORT_DIR ?? "data/exports";
mkdirSync(dir, { recursive: true });
const db = openPlayDb();
const written: string[] = [];
// EXPORT_TAG names a sharded job's files (replaces the country list for charts, suffix otherwise).
const tag = process.env.EXPORT_TAG ? `-${process.env.EXPORT_TAG}` : "";

async function dump(name: string, columns: string[], sql: string, ...params: (string | number)[]) {
  const path = join(dir, name);
  const n = await writeCsvGz(path, columns, db.prepare(sql).iterate(...params) as Iterable<any>);
  console.error(`${path}: ${n} rows`);
  written.push(path);
}

if (kind === "charts") {
  const day = args[0] ?? today();
  // Countries in the file name: runs for different countries on the same day don't overwrite each other.
  const ccs = process.env.EXPORT_TAG ?? (db.prepare("SELECT DISTINCT country FROM play_chart_snapshots WHERE day = ? ORDER BY country")
    .all(day) as any[]).map((r) => r.country).join("+");
  if (!ccs) throw new Error(`no play chart snapshots for ${day}`);
  await dump(`play-charts-${ccs}-${day}.csv.gz`, ["day", "country", "collection", "category", "rank", "package"],
    `SELECT day, country, collection, category, rank, package FROM play_chart_snapshots WHERE day = ?
     ORDER BY country, collection, category, rank`, day);
  // Stats of charted apps only (the full catalog goes through sweep exports).
  await dump(`play-chartstats-${ccs}-${day}.csv.gz`, STAT_COLUMNS,
    `${STATS_SQL} WHERE s.day = ?1 AND (
       EXISTS (SELECT 1 FROM play_chart_snapshots c WHERE c.day = s.day AND c.country = s.country AND c.package = s.package)
       -- details rows are stored once, in DETAILS_COUNTRY, even for apps charting elsewhere
       OR (s.source = 'details' AND EXISTS (SELECT 1 FROM play_chart_snapshots c WHERE c.day = s.day AND c.package = s.package)))`, day);
  // Metadata (icon, release date, genre…) of the apps detailed today, so daily consumers don't
  // wait for the weekly catalog export.
  await dump(`play-apps-${ccs}-${day}.csv.gz`, APP_COLUMNS,
    `SELECT ${APP_COLUMNS.join(", ")} FROM play_apps
     WHERE package IN (SELECT package FROM play_stats WHERE day = ? AND source = 'details') ORDER BY package`, day);
} else if (kind === "sweep") {
  const cc = (args[0] ?? "us").toLowerCase();
  const day = args[1] ?? (db.prepare(
    "SELECT day FROM play_sweep_runs WHERE country = ? AND finished IS NOT NULL ORDER BY day DESC LIMIT 1",
  ).get(cc) as any)?.day;
  if (!day) throw new Error(`no finished play sweep pass for ${cc}`);
  await dump(`play-stats-${cc}${tag}-${day}.csv.gz`, STAT_COLUMNS,
    `${STATS_SQL} WHERE s.day = ? AND s.country = ? AND s.source = 'details'`, day, cc);
} else if (kind === "catalog") {
  await dump(`play-catalog${tag}-${today()}.csv.gz`, ["package", "first_seen", "source", "last_details", "details_found"],
    "SELECT package, first_seen, source, last_details, details_found FROM play_catalog ORDER BY package");
  await dump(`play-apps${tag}-${today()}.csv.gz`, APP_COLUMNS, `SELECT ${APP_COLUMNS.join(", ")} FROM play_apps ORDER BY package`);
} else {
  console.error("usage: play/export.ts charts [DAY] | sweep CC [DAY] | catalog");
  process.exit(2);
}
db.close();
console.log(written.join("\n"));
