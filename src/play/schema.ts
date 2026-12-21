// Google Play tables, created in an existing node:sqlite database (shared with the iOS tables).
// openPlayDb() opens DB_PATH (default data/store.sqlite) and applies this schema.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function createPlaySchema(db: DatabaseSync) {
  db.exec(`
    -- One row per (day, country, collection, category, rank). Up to 200 ranks per chart.
    CREATE TABLE IF NOT EXISTS play_chart_snapshots (
      day        TEXT NOT NULL,
      country    TEXT NOT NULL,
      collection TEXT NOT NULL,        -- topselling_free | topselling_paid | topgrossing
      category   TEXT NOT NULL,        -- APPLICATION (all apps), GAME (all games), GAME_PUZZLE…
      rank       INTEGER NOT NULL,
      package    TEXT NOT NULL,
      PRIMARY KEY (day, country, collection, category, rank)
    ) WITHOUT ROWID; -- rows stored in key order: no second copy of the key (app-charts src/compact.ts converts older files)
    CREATE INDEX IF NOT EXISTS idx_play_snap_pkg ON play_chart_snapshots(package, country, collection, day);

    -- Latest known metadata (English, hl=en).
    CREATE TABLE IF NOT EXISTS play_apps (
      package        TEXT PRIMARY KEY,
      title          TEXT,
      developer      TEXT,
      developer_id   TEXT,
      category       TEXT,             -- GAME_BOARD
      genre          TEXT,             -- Board
      released       TEXT,
      content_rating TEXT,
      icon           TEXT,
      similar        TEXT,             -- space-separated package ids (details page "Similar apps")
      more_by_dev    TEXT,             -- space-separated package ids
      first_seen     TEXT NOT NULL,
      last_seen      TEXT
    );

    -- Daily numbers. source = chart (fields embedded in chart entries) or details (full page).
    -- installs_exact and rating_count are global; rating_avg / price / iap are per country.
    CREATE TABLE IF NOT EXISTS play_stats (
      day            TEXT NOT NULL,
      country        TEXT NOT NULL,
      package        TEXT NOT NULL,
      installs_min   INTEGER,          -- bucket floor: "10,000,000+" -> 10000000
      installs_exact INTEGER,
      rating_avg     REAL,
      rating_count   INTEGER,
      review_count   INTEGER,
      ratings_hist   TEXT,             -- "n1 n2 n3 n4 n5" (1★..5★)
      price          REAL,
      currency       TEXT,
      iap_min        REAL,
      iap_max        REAL,
      iap_text       TEXT,
      contains_ads   INTEGER,
      version        TEXT,
      updated        TEXT,
      source         TEXT NOT NULL,
      PRIMARY KEY (day, country, package)
    ) WITHOUT ROWID; -- rows stored in key order: no second copy of the key (app-charts src/compact.ts converts older files)

    -- Every package id ever seen (charts, sitemaps, similar/developer links): the long-tail queue.
    -- The implicit rowid is the sweep shard key and cursor.
    CREATE TABLE IF NOT EXISTS play_catalog (
      package       TEXT PRIMARY KEY,
      first_seen    TEXT NOT NULL,
      source        TEXT NOT NULL,     -- chart | sitemap | related
      last_details  TEXT,              -- day of the last details fetch
      details_found INTEGER            -- 1 = page found, 0 = 404 (removed / not in that country)
    );
    CREATE INDEX IF NOT EXISTS idx_play_catalog_pending ON play_catalog(last_details);

    CREATE TABLE IF NOT EXISTS play_sitemap_files (
      url         TEXT PRIMARY KEY,
      fetched_day TEXT NOT NULL,
      apps        INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS play_sweep_runs (
      country  TEXT NOT NULL,
      day      TEXT NOT NULL,
      shards   INTEGER NOT NULL,
      looked   INTEGER NOT NULL DEFAULT 0,
      found    INTEGER NOT NULL DEFAULT 0,
      finished TEXT,
      PRIMARY KEY (country, day)
    );
    CREATE TABLE IF NOT EXISTS play_sweep_cursor (
      country    TEXT NOT NULL,
      day        TEXT NOT NULL,
      shard      INTEGER NOT NULL,
      last_rowid INTEGER NOT NULL,
      PRIMARY KEY (country, day, shard)
    );
  `);
}

export function openPlayDb(): DatabaseSync {
  const path = process.env.DB_PATH ?? "data/store.sqlite";
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 30000;");
  createPlaySchema(db);
  return db;
}

export const today = () => new Date().toISOString().slice(0, 10);
