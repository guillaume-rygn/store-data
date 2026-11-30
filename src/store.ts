import type { DatabaseSync } from "node:sqlite";
import type { LookupResult } from "./apple.ts";

// Persist iTunes Lookup results: app metadata (apps) + daily stats (app_stats).
export function saveLookups(db: DatabaseSync, day: string, country: string, results: LookupResult[]) {
  const upsertApp = db.prepare(`
    INSERT INTO apps (app_id, bundle_id, name, developer, primary_genre, genre_name, release_date, url, icon, first_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(app_id) DO UPDATE SET
      -- Localized fields: the US storefront is canonical, other countries only fill gaps.
      name = CASE WHEN ?11 OR apps.name IS NULL THEN COALESCE(excluded.name, apps.name) ELSE apps.name END,
      developer = CASE WHEN ?11 OR apps.developer IS NULL THEN COALESCE(excluded.developer, apps.developer) ELSE apps.developer END,
      bundle_id = COALESCE(apps.bundle_id, excluded.bundle_id),
      primary_genre = COALESCE(excluded.primary_genre, apps.primary_genre),
      genre_name = CASE WHEN ?11 OR apps.genre_name IS NULL THEN COALESCE(excluded.genre_name, apps.genre_name) ELSE apps.genre_name END,
      release_date = COALESCE(apps.release_date, excluded.release_date),
      url = COALESCE(apps.url, excluded.url),
      icon = COALESCE(excluded.icon, apps.icon)`);
  const insStats = db.prepare(`
    INSERT OR REPLACE INTO app_stats (day, country, app_id, rating_count, rating_avg, price, version, version_date, size_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of results) {
    upsertApp.run(r.trackId, r.bundleId ?? null, r.trackName ?? null, r.artistName ?? null,
      r.primaryGenreId ?? null, r.primaryGenreName ?? null, r.releaseDate?.slice(0, 10) ?? null,
      r.trackViewUrl?.replace(/\?uo=\d+$/, "") ?? null, r.artworkUrl512 ?? r.artworkUrl100 ?? null, day, country === "us" ? 1 : 0);
    insStats.run(day, country, r.trackId, r.userRatingCount ?? null, r.averageUserRating ?? null,
      r.price ?? null, r.version ?? null, r.currentVersionReleaseDate?.slice(0, 10) ?? null,
      r.fileSizeBytes ? Number(r.fileSizeBytes) : null);
  }
}
