// Discover the Google Play long tail. Two sources, both feeding play_catalog:
//
//  sitemaps (default): play.google.com/robots.txt declares sitemaps-index-{0,1}.xml, which list
//    ~88k gzipped sitemap files (regenerated every few days, date in the file name). Each file mixes
//    books, movies, people and ~40-60 app URLs (/store/apps/details?id=…). Resumable: finished
//    files are recorded and skipped for REFRESH_DAYS (file names change on regeneration, so a new
//    generation is fetched again, finding only the new packages).
//  crawl: details pages of packages never fetched yet (last_details IS NULL), oldest first. Each
//    page adds its "Similar apps" and "More by developer" ids to the queue, so this is a resumable
//    breadth-first crawl seeded by the charts / sitemaps. Stats are stored as for a sweep (CRAWL_COUNTRY).
//
//   MAX_FILES=200 CONCURRENCY=4 node src/play/catalog.ts
//   SITEMAP_SLICE=3/64 node src/play/catalog.ts     # every 64th sitemap file: spread the catalog over jobs/weeks
//   MAX_MINUTES=60 [MAX_PAGES=10000] node src/play/catalog.ts crawl
import { gunzipSync } from "node:zlib";
import { openPlayDb, today } from "./schema.ts";
import { request, runPool, Throttled } from "./http.ts";
import { fetchDetails } from "./google.ts";
import { saveDetails, tx } from "./store.ts";

const mode = process.argv[2] ?? "sitemaps";
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const DELAY_MS = Number(process.env.DELAY_MS ?? 500);
const MAX_FILES = Number(process.env.MAX_FILES ?? Infinity);
const MAX_PAGES = Number(process.env.MAX_PAGES ?? Infinity); // crawl only
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 300);
const REFRESH_DAYS = Number(process.env.REFRESH_DAYS ?? 7);
const deadline = Date.now() + MAX_MINUTES * 60_000;
const day = today();

const db = openPlayDb();
const count = () => (db.prepare("SELECT COUNT(*) n FROM play_catalog").get() as any).n as number;
const before = count();
let result: { done: number; errors: number; stopped: boolean };

if (mode === "sitemaps") {
  const robots = (await request("https://play.google.com/robots.txt")).text;
  const indexes = [...robots.matchAll(/^Sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  if (!indexes.length) throw new Error("no Sitemap: line in robots.txt");
  const done = db.prepare("SELECT 1 FROM play_sitemap_files WHERE url = ? AND fetched_day >= date(?, ?)");
  const todo: string[] = [];
  for (const idx of indexes) {
    const files = [...(await request(idx)).text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
    for (const url of files) if (!done.get(url, day, `-${REFRESH_DAYS} days`)) todo.push(url);
    console.log(`${idx}: ${files.length} files`);
  }
  const [si, sn] = (process.env.SITEMAP_SLICE ?? "1/1").split("/").map(Number);
  const jobs = todo.filter((_, k) => k % sn === si - 1).slice(0, MAX_FILES);
  console.log(`${todo.length} sitemap files not fetched in the last ${REFRESH_DAYS} days, fetching ${jobs.length}`);
  const add = db.prepare("INSERT OR IGNORE INTO play_catalog (package, first_seen, source) VALUES (?, ?, 'sitemap')");
  const markDone = db.prepare("INSERT OR REPLACE INTO play_sitemap_files (url, fetched_day, apps) VALUES (?, ?, ?)");
  result = await runPool(jobs, {
    concurrency: CONCURRENCY, delayMs: DELAY_MS, deadline, label: "sitemaps",
    work: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.status === 429 || res.status >= 500) throw new Throttled(`HTTP ${res.status} ${url}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let body = Buffer.from(await res.arrayBuffer());
      if (body[0] === 0x1f && body[1] === 0x8b) body = gunzipSync(body);
      const ids = new Set<string>();
      for (const m of body.toString("utf8").matchAll(/<loc>https:\/\/play\.google\.com\/store\/apps\/details\?id=([\w.]+)/g)) ids.add(m[1]);
      tx(db, () => {
        for (const id of ids) add.run(id, day);
        markDone.run(url, day, ids.size);
      });
    },
  });
} else if (mode === "crawl") {
  const country = (process.env.CRAWL_COUNTRY ?? "us").toLowerCase();
  const BATCH = 5000;
  const pending = db.prepare("SELECT package FROM play_catalog WHERE last_details IS NULL ORDER BY rowid LIMIT ?");
  const markTried = db.prepare("UPDATE play_catalog SET last_details = ? WHERE package = ?");
  result = { done: 0, errors: 0, stopped: false };
  // Batches, because each batch grows the queue it is drawn from.
  while (Date.now() < deadline && !result.stopped && result.done < MAX_PAGES) {
    const pkgs = (pending.all(Math.min(BATCH, MAX_PAGES - result.done)) as any[]).map((r) => r.package as string);
    if (!pkgs.length) break;
    const r = await runPool(pkgs, {
      concurrency: CONCURRENCY, delayMs: DELAY_MS, deadline, label: "crawl",
      work: async (pkg) => {
        try {
          const d = await fetchDetails(pkg, country);
          tx(db, () => saveDetails(db, day, country, pkg, d));
        } catch (err) {
          // A page that fails for a non-throttling reason would come back forever: mark it tried.
          if (!(err instanceof Throttled)) markTried.run(day, pkg);
          throw err;
        }
      },
    });
    result.done += r.done;
    result.errors += r.errors;
    result.stopped = r.stopped;
    console.log(`crawl: catalog ${count()}, pending ${(db.prepare("SELECT COUNT(*) n FROM play_catalog WHERE last_details IS NULL").get() as any).n}`);
  }
} else {
  console.error("usage: catalog.ts [sitemaps|crawl]");
  process.exit(2);
}

console.log(`done: ${result.done} ${mode === "crawl" ? "pages" : "files"}, ${result.errors} failed, catalog ${before} -> ${count()} packages`);
db.close();
if (result.errors || result.stopped) process.exitCode = 1;
