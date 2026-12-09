// Organic App Store search ranks for one term: the iTunes Search API top 50 (or up to 200,
// the API's maximum, for terms someone tracks), into keyword_ranks.
import type { DatabaseSync } from "node:sqlite";
import { fetchText } from "./pool.ts";

export async function rankTerm(db: DatabaseSync, day: string, country: string, term: string, limit = 50) {
  const { status, text } = await fetchText(
    `https://itunes.apple.com/search?${new URLSearchParams({ term, country, entity: "software", limit: String(Math.min(200, Math.max(1, limit))) })}`);
  if (status !== 200) throw new Error(`HTTP ${status}`);
  const results = JSON.parse(text.trim()).results ?? [];
  db.exec("BEGIN");
  try {
    // Replace the whole list: a shorter result must not keep an earlier run's tail ranks.
    db.prepare("DELETE FROM keyword_ranks WHERE day = ? AND country = ? AND term = ?").run(day, country, term);
    const ins = db.prepare("INSERT OR REPLACE INTO keyword_ranks (day, country, term, rank, app_id, rating_count) VALUES (?, ?, ?, ?, ?, ?)");
    results.forEach((x: any, i: number) => ins.run(day, country, term, i + 1, x.trackId, x.userRatingCount ?? null));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return results.length as number;
}
