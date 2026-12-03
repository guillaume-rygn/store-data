// Keyword tables: autocomplete suggestions and organic search ranks.
import type { DatabaseSync } from "node:sqlite";

export function createKeywordSchema(db: DatabaseSync) {
  db.exec(`
    -- App Store search autocomplete: the fewer letters a term needs to be suggested, the
    -- more it is searched. Popularity proxy when Apple Ads data is missing.
    CREATE TABLE IF NOT EXISTS keyword_hints (
      day         TEXT NOT NULL,
      country     TEXT NOT NULL,
      term        TEXT NOT NULL,
      min_prefix  INTEGER NOT NULL,   -- shortest prefix length that suggests the term
      position    INTEGER NOT NULL,   -- 0-based position in that prefix's suggestions
      score       INTEGER NOT NULL,   -- 1–100
      PRIMARY KEY (day, country, term)
    );

    -- Organic search results per term (iTunes Search API), for keyword difficulty.
    CREATE TABLE IF NOT EXISTS keyword_ranks (
      day      TEXT NOT NULL,
      country  TEXT NOT NULL,
      term     TEXT NOT NULL,
      rank     INTEGER NOT NULL,
      app_id   INTEGER NOT NULL,
      rating_count INTEGER,          -- userRatingCount in the search result
      PRIMARY KEY (day, country, term, rank)
    );
    CREATE INDEX IF NOT EXISTS idx_kwranks_term ON keyword_ranks(country, term, day);
    CREATE INDEX IF NOT EXISTS idx_kwranks_app ON keyword_ranks(app_id, country, day);
  `);
}
