// Persist chart entries and details pages into the play_* tables (callers wrap in a transaction).
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { parseIap, type ChartEntry, type Details } from "./google.ts";

const cache = new WeakMap<DatabaseSync, Record<string, StatementSync>>();

function stmts(db: DatabaseSync) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    snap: db.prepare(`INSERT OR REPLACE INTO play_chart_snapshots (day, country, collection, category, rank, package)
      VALUES (?, ?, ?, ?, ?, ?)`),
    // Chart entries only fill gaps: details pages are authoritative for app metadata.
    appFromChart: db.prepare(`INSERT INTO play_apps (package, title, developer, genre, content_rating, icon, first_seen, last_seen)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
      ON CONFLICT(package) DO UPDATE SET
        title = COALESCE(play_apps.title, excluded.title), developer = COALESCE(play_apps.developer, excluded.developer),
        genre = COALESCE(play_apps.genre, excluded.genre), content_rating = COALESCE(play_apps.content_rating, excluded.content_rating),
        icon = COALESCE(excluded.icon, play_apps.icon), last_seen = excluded.last_seen`),
    appFromDetails: db.prepare(`INSERT INTO play_apps (package, title, developer, developer_id, category, genre, released,
        content_rating, icon, similar, more_by_dev, first_seen, last_seen)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
      ON CONFLICT(package) DO UPDATE SET
        title = COALESCE(excluded.title, play_apps.title), developer = COALESCE(excluded.developer, play_apps.developer),
        developer_id = COALESCE(excluded.developer_id, play_apps.developer_id),
        category = COALESCE(excluded.category, play_apps.category), genre = COALESCE(excluded.genre, play_apps.genre),
        released = COALESCE(excluded.released, play_apps.released),
        content_rating = COALESCE(excluded.content_rating, play_apps.content_rating),
        icon = COALESCE(excluded.icon, play_apps.icon),
        similar = COALESCE(NULLIF(excluded.similar, ''), play_apps.similar),
        more_by_dev = COALESCE(NULLIF(excluded.more_by_dev, ''), play_apps.more_by_dev),
        last_seen = excluded.last_seen`),
    // Merge: a details row upgrades a chart row of the same (day, country, package), never the reverse.
    stats: db.prepare(`INSERT INTO play_stats (day, country, package, installs_min, installs_exact, rating_avg, rating_count,
        review_count, ratings_hist, price, currency, iap_min, iap_max, iap_text, contains_ads, version, updated, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, country, package) DO UPDATE SET
        installs_min = COALESCE(excluded.installs_min, installs_min), installs_exact = COALESCE(excluded.installs_exact, installs_exact),
        rating_avg = COALESCE(excluded.rating_avg, rating_avg), rating_count = COALESCE(excluded.rating_count, rating_count),
        review_count = COALESCE(excluded.review_count, review_count), ratings_hist = COALESCE(excluded.ratings_hist, ratings_hist),
        price = COALESCE(excluded.price, price), currency = COALESCE(excluded.currency, currency),
        iap_min = COALESCE(excluded.iap_min, iap_min), iap_max = COALESCE(excluded.iap_max, iap_max),
        iap_text = COALESCE(excluded.iap_text, iap_text), contains_ads = COALESCE(excluded.contains_ads, contains_ads),
        version = COALESCE(excluded.version, version), updated = COALESCE(excluded.updated, updated),
        source = CASE WHEN excluded.source = 'details' THEN 'details' ELSE source END`),
    catalog: db.prepare("INSERT OR IGNORE INTO play_catalog (package, first_seen, source) VALUES (?, ?, ?)"),
    detailsDone: db.prepare("UPDATE play_catalog SET last_details = ?, details_found = ? WHERE package = ?"),
  };
  cache.set(db, s);
  return s;
}

export function saveChart(db: DatabaseSync, day: string, country: string, collection: string, category: string, entries: ChartEntry[]) {
  const s = stmts(db);
  for (const e of entries) {
    s.snap.run(day, country, collection, category, e.rank, e.pkg);
    s.appFromChart.run(e.pkg, e.title, e.developer, e.genre, e.contentRating, e.icon, day);
    const { min, max } = parseIap(e.iapText);
    s.stats.run(day, country, e.pkg, e.installsMin, null, e.ratingAvg, null, null, null, e.price, e.currency,
      min, max, e.iapText, null, null, null, "chart");
    s.catalog.run(e.pkg, day, "chart");
  }
}

// d = null: the page 404s in this country (removed, or geo-restricted).
export function saveDetails(db: DatabaseSync, day: string, country: string, pkg: string, d: Details | null) {
  const s = stmts(db);
  s.catalog.run(pkg, day, "related");
  s.detailsDone.run(day, d ? 1 : 0, pkg);
  if (!d) return;
  s.appFromDetails.run(pkg, d.title, d.developer, d.developerId, d.category, d.genre, d.released, d.contentRating,
    d.icon, d.similar.join(" "), d.moreByDev.join(" "), day);
  s.stats.run(day, country, pkg, d.installsMin, d.installsExact, d.ratingAvg, d.ratingCount, d.reviewCount,
    d.ratingsHist?.join(" ") ?? null, d.price, d.currency, d.iapMin, d.iapMax, d.iapText, d.containsAds ? 1 : 0,
    d.version, d.updated, "details");
  // Discovery: every linked package joins the catalog queue.
  for (const id of [...d.similar, ...d.moreByDev]) s.catalog.run(id, day, "related");
}

export function tx(db: DatabaseSync, fn: () => void) {
  db.exec("BEGIN");
  try {
    fn();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
