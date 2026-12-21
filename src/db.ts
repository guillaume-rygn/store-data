import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Read at call time so a caller can set DB_PATH before opening.
export const dbPath = () => process.env.DB_PATH ?? "data/store.sqlite";

export function openDb(): DatabaseSync {
  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 30000;

    -- One row per (day, country, chart, genre, rank). genre 0 = all categories.
    CREATE TABLE IF NOT EXISTS chart_snapshots (
      day      TEXT NOT NULL,
      country  TEXT NOT NULL,
      chart    TEXT NOT NULL,          -- free | paid | grossing
      genre    INTEGER NOT NULL,
      rank     INTEGER NOT NULL,
      app_id   INTEGER NOT NULL,
      PRIMARY KEY (day, country, chart, genre, rank)
    ) WITHOUT ROWID; -- rows stored in key order: no second copy of the key (app-charts src/compact.ts converts older files)
    CREATE INDEX IF NOT EXISTS idx_snap_app ON chart_snapshots(app_id, country, chart, day);

    CREATE TABLE IF NOT EXISTS apps (
      app_id        INTEGER PRIMARY KEY,
      bundle_id     TEXT,
      name          TEXT,
      developer     TEXT,
      primary_genre INTEGER,
      genre_name    TEXT,
      release_date  TEXT,
      url           TEXT,
      icon          TEXT,
      first_seen    TEXT NOT NULL
    );

    -- Daily metadata from the iTunes Lookup API (rating count delta is a download proxy).
    CREATE TABLE IF NOT EXISTS app_stats (
      day             TEXT NOT NULL,
      country         TEXT NOT NULL,
      app_id          INTEGER NOT NULL,
      rating_count    INTEGER,
      rating_avg      REAL,
      price           REAL,
      version         TEXT,
      version_date    TEXT,
      size_bytes      INTEGER,
      PRIMARY KEY (day, country, app_id)
    ) WITHOUT ROWID; -- rows stored in key order: no second copy of the key (app-charts src/compact.ts converts older files)
    CREATE INDEX IF NOT EXISTS idx_stats_app ON app_stats(app_id, country, day);
    CREATE INDEX IF NOT EXISTS idx_apps_release ON apps(release_date);

    -- Every app id found in apps.apple.com sitemaps (full catalog discovery).
    CREATE TABLE IF NOT EXISTS catalog (
      app_id          INTEGER PRIMARY KEY,
      slug            TEXT,
      storefronts     INTEGER NOT NULL DEFAULT 0,  -- countries listing it in sitemaps
      is_new          INTEGER NOT NULL DEFAULT 0,  -- seen in the new-app sitemap
      first_seen      TEXT NOT NULL,
      last_lookup     TEXT,                        -- day of the last Lookup sweep
      lookup_found    INTEGER                      -- 1 found in sweep country, 0 not, NULL never tried
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_lookup ON catalog(last_lookup);

    -- A sweep pass = one full Lookup pass over the catalog for one country.
    -- Its stats are all stored under the pass start day, so two passes give a clean delta.
    CREATE TABLE IF NOT EXISTS sweep_runs (
      country   TEXT NOT NULL,
      day       TEXT NOT NULL,
      shards    INTEGER NOT NULL,
      finished  TEXT,
      looked    INTEGER NOT NULL DEFAULT 0,
      found     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (country, day)
    );
    CREATE TABLE IF NOT EXISTS sweep_cursor (
      country     TEXT NOT NULL,
      day         TEXT NOT NULL,
      shard       INTEGER NOT NULL,
      last_app_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (country, day, shard)
    );


    -- App Store product page (apps.apple.com), per storefront. Prices are in the storefront currency.
    CREATE TABLE IF NOT EXISTS app_pages (
      day            TEXT NOT NULL,
      country        TEXT NOT NULL,
      app_id         INTEGER NOT NULL,
      found          INTEGER NOT NULL,     -- 0 = no page in this storefront
      subtitle       TEXT,
      iap            TEXT,                 -- JSON [[name, price], ...] as listed (top in-app purchases)
      iap_min        REAL,
      iap_max        REAL,
      ratings_hist   TEXT,                 -- JSON [5★, 4★, 3★, 2★, 1★] counts
      similar        TEXT,                 -- JSON [app_id, ...] "You Might Also Like"
      more_by_dev    TEXT,                 -- JSON [app_id, ...]
      privacy        TEXT,                 -- JSON {privacy type: [categories]}
      tracks         INTEGER,              -- declares "Data Used to Track You" (ad SDK signal)
      featured       TEXT,                 -- JSON [editorial story headings]
      editors_choice INTEGER,
      age_rating     TEXT,
      PRIMARY KEY (day, country, app_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pages_app ON app_pages(app_id, country, day);

    -- Most recent customer reviews (RSS), accumulated across fetches.
    CREATE TABLE IF NOT EXISTS reviews (
      country    TEXT NOT NULL,
      app_id     INTEGER NOT NULL,
      review_id  INTEGER NOT NULL,
      updated    TEXT,
      rating     INTEGER,
      version    TEXT,
      author     TEXT,
      title      TEXT,
      content    TEXT,
      fetched    TEXT NOT NULL,
      PRIMARY KEY (country, app_id, review_id)
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_fetched ON reviews(fetched);

    CREATE TABLE IF NOT EXISTS sitemap_files (
      url         TEXT PRIMARY KEY,
      fetched_day TEXT NOT NULL,
      urls        INTEGER NOT NULL
    );
  `);
  return db;
}

// Latest day with chart snapshots for a storefront.
export const latestDay = (db: DatabaseSync, country: string): string | undefined =>
  (db.prepare("SELECT MAX(day) d FROM chart_snapshots WHERE country = ?").get(country) as any)?.d ?? undefined;

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
