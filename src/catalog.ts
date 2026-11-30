// Discover the whole iOS catalog from the sitemaps declared in apps.apple.com/robots.txt.
// Each app appears once per storefront (gh/kr/ru…); we dedupe by app id and count storefronts.
// Resumable: finished sitemap files are recorded and skipped for REFRESH_DAYS.
//
//   node src/catalog.ts            # all files
//   MAX_FILES=20 node src/catalog.ts
import { gunzipSync } from "node:zlib";
import { openDb, today } from "./db.ts";
import { sleep, UA as USER_AGENT } from "./apple.ts";

const INDEXES = [
  { url: "https://apps.apple.com/sitemaps_apps_index_new-app_1.xml", isNew: 1 },
  { url: "https://apps.apple.com/sitemaps_apps_index_app_1.xml", isNew: 0 },
];
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const MAX_FILES = Number(process.env.MAX_FILES ?? Infinity);
const REFRESH_DAYS = Number(process.env.REFRESH_DAYS ?? 7);
const UA = { "User-Agent": USER_AGENT };
const day = today();

async function get(url: string, attempts = 5): Promise<Buffer> {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (i >= attempts) throw new Error(`${url}: ${err}`);
      await sleep(1500 * 2 ** i);
    }
  }
}

const db = openDb();
const done = db.prepare("SELECT 1 FROM sitemap_files WHERE url = ? AND fetched_day >= date(?, ?)");
const markDone = db.prepare("INSERT OR REPLACE INTO sitemap_files (url, fetched_day, urls) VALUES (?, ?, ?)");
const upsert = db.prepare(`
  INSERT INTO catalog (app_id, slug, storefronts, is_new, first_seen) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(app_id) DO UPDATE SET
    slug = COALESCE(catalog.slug, excluded.slug),
    storefronts = MAX(catalog.storefronts, excluded.storefronts),
    is_new = MAX(catalog.is_new, excluded.is_new)`);

const queue: { url: string; isNew: number }[] = [];
for (const idx of INDEXES) {
  const xml = (await get(idx.url)).toString("utf8");
  const files = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  for (const url of files) {
    if (!done.get(url, day, `-${REFRESH_DAYS} days`)) queue.push({ url, isNew: idx.isNew });
  }
  console.log(`${idx.url}: ${files.length} files`);
}
const todo = queue.slice(0, MAX_FILES);
console.log(`${todo.length} sitemap files to fetch`);

const before = (db.prepare("SELECT COUNT(*) n FROM catalog").get() as any).n;
let processed = 0, failures = 0;
const started = Date.now();

async function worker() {
  for (let job = todo.shift(); job; job = todo.shift()) {
    try {
      let body = await get(job.url);
      if (job.url.endsWith(".gz")) body = gunzipSync(body);
      const text = body.toString("utf8");
      // https://apps.apple.com/{cc}/app/{slug}/id{digits}
      const perApp = new Map<number, { slug: string; n: number }>();
      let urls = 0;
      for (const m of text.matchAll(/<loc>https:\/\/apps\.apple\.com\/[a-z]{2}\/app\/([^/<]*)\/id(\d+)/g)) {
        urls++;
        const id = Number(m[2]);
        const cur = perApp.get(id);
        if (cur) cur.n++;
        else perApp.set(id, { slug: decodeURIComponent(m[1]), n: 1 });
      }
      db.exec("BEGIN");
      for (const [id, v] of perApp) upsert.run(id, v.slug, v.n, job.isNew, day);
      markDone.run(job.url, day, urls);
      db.exec("COMMIT");
    } catch (err) {
      failures++;
      console.error(`FAIL ${err}`);
    }
    processed++;
    if (processed % 25 === 0) {
      const n = (db.prepare("SELECT COUNT(*) n FROM catalog").get() as any).n;
      const rate = processed / ((Date.now() - started) / 60000);
      console.log(`${processed} files, catalog ${n} apps, ${rate.toFixed(0)} files/min`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const after = (db.prepare("SELECT COUNT(*) n FROM catalog").get() as any).n;
console.log(`done: ${processed} files, ${failures} failed, catalog ${before} -> ${after} apps`);
db.close();
if (failures) process.exitCode = 1;
