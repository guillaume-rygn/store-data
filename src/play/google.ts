// Google Play has no public API. Two unauthenticated web endpoints, the same ones the
// play.google.com front end and the open-source google-play-scraper packages use:
//  - top charts: POST /_/PlayStoreUi/data/batchexecute, rpc "vyAe2", cluster [2, collection, category].
//    Returns at most 200 ranks (num > 200 is capped; the continuation token is rejected).
//    Each entry already carries title, developer, icon, rating avg, price, installs bucket and IAP range.
//  - app details: GET /store/apps/details?id=…&hl=…&gl=…, parsed from the AF_initDataCallback
//    blobs embedded in the HTML ("ds:5" holds the app; similar / more-by clusters sit in another ds).
// Both are positional JSON arrays: index paths below were checked against live pages (Nov 2026)
// and are the fragile part. Installs (bucket + exact count) and rating count are global;
// rating avg, price, currency and IAP range depend on gl (the country).
import { request } from "./http.ts";

export type Collection = "topselling_free" | "topselling_paid" | "topgrossing";
export const COLLECTIONS: Collection[] = ["topselling_free", "topselling_paid", "topgrossing"];

// Category ids as used in /store/apps/category/{ID}. APPLICATION = all apps, GAME = all games.
export const CATEGORIES = [
  "APPLICATION", "GAME", "FAMILY",
  "ART_AND_DESIGN", "AUTO_AND_VEHICLES", "BEAUTY", "BOOKS_AND_REFERENCE", "BUSINESS", "COMICS",
  "COMMUNICATION", "DATING", "EDUCATION", "ENTERTAINMENT", "EVENTS", "FINANCE", "FOOD_AND_DRINK",
  "HEALTH_AND_FITNESS", "HOUSE_AND_HOME", "LIBRARIES_AND_DEMO", "LIFESTYLE", "MAPS_AND_NAVIGATION",
  "MEDICAL", "MUSIC_AND_AUDIO", "NEWS_AND_MAGAZINES", "PARENTING", "PERSONALIZATION", "PHOTOGRAPHY",
  "PRODUCTIVITY", "SHOPPING", "SOCIAL", "SPORTS", "TOOLS", "TRAVEL_AND_LOCAL", "VIDEO_PLAYERS",
  "WATCH_FACE", "WEATHER",
  "GAME_ACTION", "GAME_ADVENTURE", "GAME_ARCADE", "GAME_BOARD", "GAME_CARD", "GAME_CASINO",
  "GAME_CASUAL", "GAME_EDUCATIONAL", "GAME_MUSIC", "GAME_PUZZLE", "GAME_RACING", "GAME_ROLE_PLAYING",
  "GAME_SIMULATION", "GAME_SPORTS", "GAME_STRATEGY", "GAME_TRIVIA", "GAME_WORD",
];

const BASE = "https://play.google.com";
// Item "feature" list sent by the web client. Only 113 is required (without it the cluster comes back
// empty); the others don't change the payload, kept as the web client sends them.
const FEATURES = [64, 1, 195, 71, 8, 72, 9, 10, 11, 139, 12, 16, 145, 148, 150, 151, 152, 27, 30, 31, 96, 32, 34,
  163, 100, 165, 104, 169, 108, 110, 113, 55, 56, 57, 122];
export const MAX_RANKS = 200;

const at = (x: any, ...path: (number | string)[]): any => {
  for (const k of path) {
    if (x === null || x === undefined) return undefined;
    x = x[k];
  }
  return x ?? undefined;
};

export type ChartEntry = {
  rank: number;
  pkg: string;
  title: string | null;
  developer: string | null;
  icon: string | null;
  genre: string | null;          // display name, localized ("Board")
  ratingAvg: number | null;
  price: number | null;          // major units (4.99)
  currency: string | null;
  installs: string | null;       // bucket text "10,000,000+"
  installsMin: number | null;
  iapText: string | null;
  contentRating: string | null;
};

export const installsFromText = (s: string | null | undefined) => {
  const n = s ? Number(s.replace(/[^\d]/g, "")) : NaN;
  return Number.isFinite(n) && s && /\d/.test(s) ? n : null;
};

// "$0.99 - $199.99 per item", "₹99.00 - ₹19,900.00 per item", "¥100 - ¥30,000 per item" (hl=en formatting).
export function parseIap(text: string | null | undefined): { min: number | null; max: number | null } {
  const nums = (text ?? "").match(/\d[\d,]*(?:\.\d+)?/g)?.map((s) => Number(s.replace(/,/g, ""))) ?? [];
  if (!nums.length) return { min: null, max: null };
  return { min: Math.min(...nums), max: Math.max(...nums) };
}

function batchUrl(rpc: string, country: string, lang: string) {
  return `${BASE}/_/PlayStoreUi/data/batchexecute?rpcids=${rpc}&source-path=%2Fstore%2Fapps&hl=${lang}&gl=${country}&rt=c`;
}

// Response framing: ")]}'\n\nLEN\n[[\"wrb.fr\",RPC,\"<json string>\",…]]\n…"
function batchPayload(text: string, rpc: string): any {
  for (const line of text.split("\n")) {
    if (!line.startsWith("[[")) continue;
    for (const part of JSON.parse(line)) {
      if (part[0] === "wrb.fr" && part[1] === rpc) {
        if (typeof part[2] !== "string") throw new Error(`${rpc}: error payload ${JSON.stringify(part[5] ?? null)}`);
        return JSON.parse(part[2]);
      }
    }
  }
  throw new Error(`${rpc}: no payload in response (${text.length} bytes)`);
}

const isEntry = (x: any) => typeof at(x, 0, 0, 0) === "string" && typeof at(x, 0, 3) === "string";

// The item list normally sits at [0][1][0][28][0]; fall back to a search if the nesting moves.
function findEntries(x: any, depth = 0): any[] | null {
  if (!Array.isArray(x) || depth > 8) return null;
  if (x.length && isEntry(x[0])) return x;
  for (const y of x) {
    const found = findEntries(y, depth + 1);
    if (found) return found;
  }
  return null;
}

export async function fetchChart(country: string, collection: Collection, category: string, lang = "en"): Promise<ChartEntry[]> {
  const inner = [[null, [[8, [20, MAX_RANKS]], true, null, FEATURES], [2, collection, category]]];
  const body = "f.req=" + encodeURIComponent(JSON.stringify([[["vyAe2", JSON.stringify(inner), null, "generic"]]]));
  const { status, text } = await request(batchUrl("vyAe2", country, lang), {
    method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
  });
  if (status !== 200) throw new Error(`chart HTTP ${status}`);
  const data = batchPayload(text, "vyAe2");
  const items = at(data, 0, 1, 0, 28, 0) ?? findEntries(data) ?? []; // empty chart: no item list at all
  return items.filter(isEntry).map((it: any, i: number): ChartEntry => {
    const a = it[0];
    const micros = at(a, 8, 1, 0, 0);
    const installs = at(a, 15) || null;
    return {
      rank: i + 1,
      pkg: a[0][0],
      title: a[3] ?? null,
      developer: at(a, 14) ?? null,
      icon: at(a, 1, 3, 2) ?? null,
      genre: at(a, 5) ?? null,
      ratingAvg: at(a, 4, 1) ?? null,
      price: typeof micros === "number" ? micros / 1e6 : null,
      currency: at(a, 8, 1, 0, 1) ?? null,
      installs,
      installsMin: installsFromText(installs),
      iapText: at(a, 29, 0) ?? null,
      contentRating: at(a, 24, 0) ?? null,
    };
  });
}

export type Details = {
  pkg: string;
  title: string | null;
  developer: string | null;
  developerId: string | null;
  category: string | null;       // GAME_BOARD
  genre: string | null;          // Board
  released: string | null;       // YYYY-MM-DD
  updated: string | null;
  version: string | null;
  installs: string | null;       // "100,000,000+"
  installsMin: number | null;
  installsExact: number | null;  // "real" installs Play still embeds in the page
  ratingAvg: number | null;
  ratingCount: number | null;
  reviewCount: number | null;
  ratingsHist: number[] | null;  // [1★, 2★, 3★, 4★, 5★]
  price: number | null;
  currency: string | null;
  iapText: string | null;
  iapMin: number | null;
  iapMax: number | null;
  containsAds: boolean;
  contentRating: string | null;
  icon: string | null;
  similar: string[];
  moreByDev: string[];
};

// Every AF_initDataCallback({key: 'ds:N', hash: '…', data: …, sideChannel: {}}) blob of a page.
export function initData(html: string): Map<string, any> {
  const out = new Map<string, any>();
  const re = /AF_initDataCallback\(\{key: '(ds:\d+)', hash: '\d+', data:([\s\S]*?), sideChannel: \{\}\}\);<\/script>/g;
  for (const m of html.matchAll(re)) {
    try {
      out.set(m[1], JSON.parse(m[2]));
    } catch { /* not JSON: skip */ }
  }
  return out;
}

const toDay = (secs: unknown) => (typeof secs === "number" && secs > 0 ? new Date(secs * 1000).toISOString().slice(0, 10) : null);

// The app record: ds:5 today, but pick whichever blob has the shape (title at [1][2][0][0], long array).
function appRecord(ds: Map<string, any>): any[] | null {
  const preferred = at(ds.get("ds:5"), 1, 2);
  if (Array.isArray(preferred) && typeof at(preferred, 0, 0) === "string") return preferred;
  for (const v of ds.values()) {
    const d = at(v, 1, 2);
    if (Array.isArray(d) && d.length > 100 && typeof at(d, 0, 0) === "string") return d;
  }
  return null;
}

// Recommendation clusters: arrays whose [21] = [items, [title, _, link]]. The link tells them apart:
// /store/apps/dev?id= or /store/apps/developer?id= = more by this developer, /collection/cluster = similar.
function clusters(ds: Map<string, any>, self: string) {
  const similar = new Set<string>(), moreBy = new Set<string>();
  const visit = (x: any, depth: number) => {
    if (!Array.isArray(x) || depth > 7) return;
    const c = x[21];
    if (Array.isArray(c) && Array.isArray(c[0]) && typeof at(c, 1, 0) === "string") {
      const link: string = at(c, 1, 2, 4, 2) ?? "";
      const target = /\/store\/apps\/dev(eloper)?\?/.test(link) ? moreBy : link.includes("/cluster") ? similar : null;
      for (const it of c[0]) {
        const id = at(it, 0, 0);
        if (target && typeof id === "string" && id !== self) target.add(id);
      }
      return;
    }
    for (const y of x) visit(y, depth + 1);
  };
  for (const [k, v] of ds) if (k !== "ds:5") visit(v, 0);
  return { similar: [...similar], moreBy: [...moreBy] };
}

export function parseDetails(pkg: string, html: string): Details | null {
  const ds = initData(html);
  const d = appRecord(ds);
  if (!d) return null;
  const offer = at(d, 57, 0, 0, 0, 0, 1, 0);
  const hist = at(d, 51, 1);
  const devLink: string = at(d, 68, 1, 4, 2) ?? "";
  const iapText = at(d, 19, 0) ?? null;
  const iap = parseIap(iapText);
  const rel = clusters(ds, pkg);
  return {
    pkg,
    title: at(d, 0, 0) ?? null,
    developer: at(d, 68, 0) ?? null,
    developerId: at(d, 68, 2) ?? (devLink.includes("id=") ? decodeURIComponent(devLink.split("id=")[1].replace(/\+/g, " ")) : null),
    category: at(d, 79, 0, 0, 2) ?? null,
    genre: at(d, 79, 0, 0, 0) ?? null,
    released: toDay(at(d, 10, 1, 0)),
    updated: toDay(at(d, 145, 0, 1, 0)),
    version: at(d, 140, 0, 0, 0) ?? null,
    installs: at(d, 13, 0) ?? null,
    installsMin: at(d, 13, 1) ?? null,
    installsExact: at(d, 13, 2) ?? null,
    ratingAvg: at(d, 51, 0, 1) ?? null,
    ratingCount: at(d, 51, 2, 1) ?? null,
    reviewCount: at(d, 51, 3, 1) ?? null,
    ratingsHist: Array.isArray(hist) ? [1, 2, 3, 4, 5].map((k) => at(hist, k, 1) ?? 0) : null,
    price: typeof at(offer, 0) === "number" ? offer[0] / 1e6 : null,
    currency: at(offer, 1) ?? null,
    iapText,
    iapMin: iap.min,
    iapMax: iap.max,
    containsAds: Boolean(at(d, 48)),
    contentRating: at(d, 9, 0) ?? null,
    icon: at(d, 95, 0, 3, 2) ?? null,
    similar: rel.similar,
    moreByDev: rel.moreBy,
  };
}

// null = not available in this country (404) or removed.
export async function fetchDetails(pkg: string, country: string, lang = "en"): Promise<Details | null> {
  const url = `${BASE}/store/apps/details?id=${encodeURIComponent(pkg)}&hl=${lang}&gl=${country}`;
  const { status, text } = await request(url);
  if (status === 404) return null;
  if (status !== 200) throw new Error(`details HTTP ${status} ${pkg}`);
  const d = parseDetails(pkg, text);
  if (!d) throw new Error(`details: no app record in page for ${pkg} (layout changed?)`);
  return d;
}
