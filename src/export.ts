// Dump collected data to compact .csv.gz files (the unit stored as GitHub release assets).
//
//   node src/export.ts charts [DAY]          -> charts-CC-DAY.csv.gz + chartstats-CC-DAY.csv.gz (CC: us+fr…)
//   node src/export.ts sweep CC [DAY]        -> stats-CC-DAY.csv.gz (latest finished pass by default)
//   node src/export.ts catalog               -> catalog-TODAY.csv.gz
//   node src/export.ts enrich [DAY]          -> pages-, reviews-CC-DAY.csv.gz (rows fetched that day)
//
// Files land in EXPORT_DIR (default data/exports); their paths are printed, one per line.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb, today } from "./db.ts";
import { createKeywordSchema } from "./kw-schema.ts";
import { writeCsvGz } from "./csv.ts";

export const STAT_COLUMNS = [
  "day", "country", "app_id", "bundle_id", "name", "developer", "primary_genre", "genre_name",
  "release_date", "rating_count", "rating_avg", "price", "version", "version_date", "size_bytes", "icon",
];
export const PAGE_COLUMNS = [
  "day", "country", "app_id", "found", "subtitle", "iap", "iap_min", "iap_max", "ratings_hist", "similar",
  "more_by_dev", "privacy", "tracks", "featured", "editors_choice", "age_rating",
];
export const REVIEW_COLUMNS = [
  "country", "app_id", "review_id", "updated", "rating", "version", "author", "title", "content", "fetched",
];
const STATS_SQL = `
  SELECT s.day, s.country, s.app_id, a.bundle_id, a.name, a.developer, a.primary_genre, a.genre_name,
         a.release_date, s.rating_count, s.rating_avg, s.price, s.version, s.version_date, s.size_bytes, a.icon
  FROM app_stats s LEFT JOIN apps a USING (app_id)`;

const [kind, ...args] = process.argv.slice(2);
const dir = process.env.EXPORT_DIR ?? "data/exports";
mkdirSync(dir, { recursive: true });
const db = openDb();
createKeywordSchema(db);
const written: string[] = [];

async function dump(name: string, columns: string[], sql: string, ...params: (string | number)[]) {
  const path = join(dir, name);
  const n = await writeCsvGz(path, columns, db.prepare(sql).iterate(...params) as Iterable<any>);
  console.error(`${path}: ${n} rows`);
  written.push(path);
}

if (kind === "charts") {
  const day = args[0] ?? today();
  // Countries in the file name: runs for different countries on the same day don't overwrite each other.
  const ccs = process.env.EXPORT_TAG ?? (db.prepare("SELECT DISTINCT country FROM chart_snapshots WHERE day = ? ORDER BY country")
    .all(day) as any[]).map((r) => r.country).join("+");
  if (!ccs) throw new Error(`no chart snapshots for ${day}`);
  await dump(`charts-${ccs}-${day}.csv.gz`, ["day", "country", "chart", "genre", "rank", "app_id"],
    "SELECT day, country, chart, genre, rank, app_id FROM chart_snapshots WHERE day = ? ORDER BY country, chart, genre, rank", day);
  // Stats of charted apps only (the full catalog goes through sweep exports).
  await dump(`chartstats-${ccs}-${day}.csv.gz`, STAT_COLUMNS,
    `${STATS_SQL} WHERE s.day = ? AND EXISTS (SELECT 1 FROM chart_snapshots c
       WHERE c.day = s.day AND c.country = s.country AND c.app_id = s.app_id)`, day);
} else if (kind === "sweep") {
  const cc = (args[0] ?? "us").toLowerCase();
  const day = args[1] ?? (db.prepare(
    "SELECT day FROM sweep_runs WHERE country = ? AND finished IS NOT NULL ORDER BY day DESC LIMIT 1",
  ).get(cc) as any)?.day;
  if (!day) throw new Error(`no finished sweep pass for ${cc}`);
  await dump(`stats-${cc}-${day}.csv.gz`, STAT_COLUMNS, `${STATS_SQL} WHERE s.day = ? AND s.country = ?`, day, cc);
} else if (kind === "catalog") {
  await dump(`catalog-${today()}.csv.gz`, ["app_id", "slug", "storefronts", "is_new", "first_seen"],
    "SELECT app_id, slug, storefronts, is_new, first_seen FROM catalog ORDER BY app_id");
} else if (kind === "keywords") {
  const day = args[0] ?? today();
  for (const [prefix, table, columns] of [
    ["kwranks", "keyword_ranks", ["day", "country", "term", "rank", "app_id", "rating_count"]],
    ["kwhints", "keyword_hints", ["day", "country", "term", "min_prefix", "position", "score"]],
  ] as [string, string, string[]][]) {
    const ccs = (db.prepare(`SELECT DISTINCT country FROM ${table} WHERE day = ? ORDER BY country`).all(day) as any[]).map((r) => r.country).join("+");
    if (ccs) await dump(`${prefix}-${ccs}-${day}.csv.gz`, columns, `SELECT ${columns.join(", ")} FROM ${table} WHERE day = ?`, day);
  }
} else if (kind === "enrich") {
  const day = args[0] ?? today();
  const parts: [string, string, string[]][] = [
    ["pages", "app_pages WHERE day = ?", PAGE_COLUMNS],
    ["reviews", "reviews WHERE fetched = ?", REVIEW_COLUMNS],
  ];
  for (const [prefix, from, columns] of parts) {
    const ccs = process.env.EXPORT_TAG ?? (db.prepare(`SELECT DISTINCT country FROM ${from} ORDER BY country`)
      .all(day) as any[]).map((r) => r.country).join("+");
    if (ccs) await dump(`${prefix}-${ccs}-${day}.csv.gz`, columns, `SELECT ${columns.join(", ")} FROM ${from}`, day);
  }
} else {
  console.error("usage: export.ts charts [DAY] | sweep CC [DAY] | catalog | enrich [DAY] | keywords [DAY]");
  process.exit(2);
}
db.close();
console.log(written.join("\n"));
